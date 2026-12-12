//! Uniform Dremel Recursive Columnar Shredder (`SPEC.md` §5–§6).
//!
//! Unifies singleton objects (`m == 1`), resource cohorts (`m >= 2`), nested complex /
//! `BackboneElement` arrays, and `extension[]`-by-URL shredding into ONE domain-agnostic
//! recursive schema walker (`State::code_column_group`).

use crate::engine::State;
use crate::numeric::{code_daily_set_row_fixed_k, code_int_series, exact_i64, fmt_dec, parse_dec, series_safe};
#[cfg(feature = "encode")]
use crate::range::RangeEncoder;
use crate::range::{ctx_hash, AdaptiveModel, BitModel, IntModel, Wire};
use crate::schema::{CompiledSchema, FhirElemDef, PrimKind, TYPE_KIND_RESOURCE};
use crate::view::canon_eq;
use crate::vocab::CompiledVocab;
use crate::Result;
use serde_json::{Map, Value};
use std::collections::BTreeSet;
#[cfg(feature = "encode")]
use std::collections::BTreeMap;

/// Deepest nesting of column groups coded by the schema walker; deeper objects are raw members.
pub const MAX_GROUP_DEPTH: usize = 32;

impl<'a> State<'a> {
    /// Code a slice of `m >= 1` objects of the same schema type, optionally subgrouping
    /// large cohorts (`m >= 4`) by primary `CodeableConcept` key before delegating to
    /// `code_column_group`. On return `objs` holds the Pass-1 view on both sides; with
    /// `elide_sub_ids` the objects come back grouped (subgroup-major) with their subgroup ids.
    pub(crate) fn code_cohort(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        tidx: usize,
        objs: &mut [Map<String, Value>],
        mut elide_sub_ids: Option<&mut Vec<usize>>,
        pref_korder: Option<&[String]>,
    ) -> Result<()> {
        let m = objs.len();
        if m == 0 {
            return Ok(());
        }
        if m == 1 {
            if let Some(sids) = elide_sub_ids {
                sids.clear();
                sids.push(0);
            }
            return self.code_column_group(w, tname, tidx, objs, &[]);
        }
        let has_code = primary_cc_elem(&self.resolved.schema, tidx).is_some();
        let sub_in = has_code && w.is_enc() && should_subgroup(&self.resolved.schema, &self.resolved.vocab, tidx, objs);
        if has_code && m >= 4 && w.bit(sub_in, 32768) {
            // Encoder-only analysis: which subgroup each input object goes to.
            let mut korder: Vec<String> = Vec::new();
            let mut assign = vec![0usize; m];
            if w.is_enc() {
                if let Some(pk) = pref_korder {
                    korder = pk.to_vec();
                }
                for (i, o) in objs.iter().enumerate() {
                    let k = primary_code_key(&self.resolved.vocab, o);
                    assign[i] = korder.iter().position(|x| x == &k).unwrap_or_else(|| {
                        korder.push(k);
                        korder.len() - 1
                    });
                }
            }
            let kc = { let n_ = w.u64(&mut self.im, korder.len() as u64, 0); self.count(n_) };
            let mut counts = vec![0usize; kc];
            if elide_sub_ids.is_some() {
                for &g in &assign {
                    if g < kc && w.is_enc() {
                        counts[g] += 1;
                    }
                }
                for c in &mut counts {
                    *c = { let n_ = w.u64(&mut self.im, *c as u64, 0); self.count(n_) };
                }
            } else {
                let mut gm = AdaptiveModel::uniform(kc.max(1), 8);
                for i in 0..m {
                    assign[i] = w.sym(&mut gm, assign[i]);
                    if assign[i] < kc {
                        counts[assign[i]] += 1;
                    }
                }
            }
            let src: Vec<Map<String, Value>> = objs.iter_mut().map(std::mem::take).collect();
            let mut groups: Vec<Vec<Map<String, Value>>> = vec![Vec::new(); kc];
            if w.is_enc() {
                for (i, o) in src.into_iter().enumerate() {
                    groups[assign[i]].push(o);
                }
            }
            for (g, grp) in groups.iter_mut().enumerate() {
                grp.resize(counts[g], Map::new());
            }
            // Keep input entry positions aligned when rows move into sub-cohorts.
            let positions = std::mem::take(&mut self.entry_indices);
            let mut grouped = vec![Vec::new(); kc];
            for (&g, idx) in assign.iter().zip(positions) { grouped[g].push(idx); }
            for (grp, indices) in groups.iter_mut().zip(grouped) {
                self.entry_indices = indices;
                self.code_column_group(w, tname, tidx, grp, &[])?;
                self.entry_indices.clear();
            }
            if let Some(sids) = elide_sub_ids.as_deref_mut() {
                sids.clear();
                let mut pos = 0usize;
                for (g, grp) in groups.into_iter().enumerate() {
                    for o in grp {
                        if pos < objs.len() {
                            objs[pos] = o;
                            pos += 1;
                        }
                        sids.push(g);
                    }
                }
            } else {
                let mut curs = vec![0usize; kc];
                for i in 0..m {
                    let g = assign[i];
                    objs[i] = groups.get(g).and_then(|grp| grp.get(curs[g])).cloned().unwrap_or_default();
                    if let Some(c) = curs.get_mut(g) { *c += 1; }
                }
            }
            return Ok(());
        }
        if let Some(sids) = elide_sub_ids {
            sids.clear();
            sids.resize(m, 0);
        }
        self.code_column_group(w, tname, tidx, objs, &[])
    }

    /// Encoder: whether the ordinary coder rebuilds a Coding or CodeableConcept from the vocabulary
    /// alone — every coding's system and code known, its display absent or the preferred term up
    /// to letter case and whitespace, the text absent or one of those terms — so a table row could
    /// only add cost (SPEC §3.5, informative).
    #[cfg(feature = "encode")]
    pub(crate) fn vocab_predictable(&self, obj: &Value) -> bool {
        let Some(m) = obj.as_object() else { return false; };
        let codings: Vec<&Value> = match m.get("coding") {
            Some(Value::Array(a)) => a.iter().collect(),
            Some(_) => return false,
            None if m.contains_key("code") => vec![obj],
            None => return false,
        };
        if codings.is_empty() || m.keys().any(|k| !matches!(k.as_str(), "coding" | "text" | "system" | "code" | "display" | "version" | "userSelected")) { return false; }
        let close = |d: &str, pt: &str| d == pt || crate::vocab::classify_fold(d, pt).is_some();
        let mut terms: Vec<&str> = Vec::new();
        for c in &codings {
            let (Some(s), Some(code)) = (c.get("system").and_then(Value::as_str), c.get("code").and_then(Value::as_str)) else { return false; };
            let Some((si, _)) = self.resolved.vocab.resolve_system(s) else { return false; };
            let Some((_, _, concept)) = self.resolved.vocab.systems[si].lookup(code) else { return false; };
            match c.get("display") {
                None => {}
                Some(Value::String(d)) if close(d, &concept.pt) => terms.push(&concept.pt),
                Some(_) => return false,
            }
        }
        match m.get("text").filter(|_| m.contains_key("coding")) {
            None => true,
            Some(Value::String(t)) => terms.iter().any(|pt| close(t, pt)),
            Some(_) => false,
        }
    }

    /// Convenience wrapper for coding a single typed object through the unified shredder.
    pub(crate) fn code_single_obj(
        &mut self,
        w: &mut Wire<'_, '_>,
        obj: &mut Map<String, Value>,
        tidx: usize,
    ) -> Result<()> {
        let tname = self.resolved.schema.obj.types[tidx].name.clone();
        self.code_column_group(w, &tname, tidx, std::slice::from_mut(obj), &[])
    }

    /// The calendar cohort key of a cohort, read from its Pass-1 view: among the codings of the
    /// first object's primary CodeableConcept, the first `system|code` that is a key of
    /// `calendar_grid.cohort_priors` or the `cond_on_cohort` of one; else that of `coding[0]`.
    /// Literal (Pass-2) code text is an opaque slot in the view on both sides, so it simply
    /// matches nothing.
    pub(crate) fn cal_cohort_key(&self, objs: &[Map<String, Value>]) -> Option<String> {
        let cg = self.resolved.prior.calendar_grid.as_ref()?;
        let keys = coding_keys(&self.resolved.vocab, primary_cc(objs.first()?)?);
        consulting_key(keys, |k| cg.cohort_priors.contains_key(k) || cg.cohort_priors.values().any(|p| p.cond_on_cohort.as_deref() == Some(k)))
    }

    /// Unified recursive Dremel columnar shredder for `m >= 1` objects of schema type `tidx`.
    ///
    /// On entry the encoder's `objs` hold the input; this function moves them into `src` and
    /// rebuilds `objs` element by element from what is coded, exactly as the decoder does. Every
    /// context below reads `objs` (the Pass-1 view of what is coded so far), never `src`.
    pub(crate) fn code_column_group(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        tidx: usize,
        objs: &mut [Map<String, Value>],
        skip: &[&str],
    ) -> Result<()> {
        w.check_input()?;
        // Once a card is known corrupt nothing more is decoded; the result is an error.
        let rt_flag = !std::mem::take(&mut self.patch_no_rt);
        let row_keys = self.row_keys.take();
        if self.corrupt { return Ok(()); }
        if objs.is_empty() {
            return Ok(());
        }
        // Nesting is bounded by construction: at `MAX_GROUP_DEPTH` nested column groups, objects
        // are coded as raw members (both sides know the depth), so no card can make the decoder
        // recurse without bound.
        if self.depth >= MAX_GROUP_DEPTH {
            for o in objs.iter_mut() {
                let src = std::mem::take(o);
                self.code_raw_members(w, o, src);
            }
            return Ok(());
        }
        // Series keys (SPEC §3.4): per object, handed down by the caller for rows that map one to
        // one, else the key of what encloses this group; a `code` element sets its own.
        let keys = match row_keys { Some(k) if k.len() == objs.len() => k, _ => vec![self.cur_key.clone(); objs.len()] };
        let saved_key = self.cur_key.clone();
        self.depth += 1;
        // The prediction context handed down by the enclosing column (taken, so unrelated nested
        // groups see none; restored for the next group of the same column).
        let inherited = self.pred_ctx.take();
        let r = self.code_column_group_at_depth(w, tname, tidx, objs, skip, rt_flag, keys, inherited.clone());
        self.pred_ctx = inherited;
        self.depth -= 1;
        self.cur_key = saved_key;
        r
    }

    fn code_column_group_at_depth(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        tidx: usize,
        objs: &mut [Map<String, Value>],
        skip: &[&str],
        rt_flag: bool,
        mut keys: Vec<Option<String>>,
        pred_in: Option<(String, String)>,
    ) -> Result<()> {
        let m = objs.len();

        // Singleton TableRule & VocabObj Coding fast-paths
        if m == 1 && skip.is_empty() {
            if !self.in_table_residual {
                if let Some(rules) = self.tidx.by_type.get(tname) {
                    #[cfg(feature = "encode")]
                    let hit = if w.is_enc() { self.tidx.find(tname, &Value::Object(objs[0].clone()), |o| self.vocab_predictable(o)) } else { None };
                    #[cfg(not(feature = "encode"))]
                    let hit: Option<(usize, usize, Value)> = None;
                    if w.bit(hit.is_some(), 48000) {
                        let (ri_in, row_in, mut residual) = hit.unwrap_or((0, 0, Value::Null));
                        let ri = w.uniform(ri_in as u32, rules.len() as u32) as usize;
                        let row_i = w.uniform(row_in as u32, rules[ri].len() as u32) as usize;
                        // Residual (SPEC §3.5): the object is `apply_patch(row, residual)`. A
                        // residual equal to one of the last 16 is coded as its recency index.
                        if w.bit(!residual.is_null(), 60000) {
                            let seen = &self.table_resid_seen;
                            let rpos = if w.is_enc() { seen.iter().position(|x| canon_eq(x, &residual)) } else { None };
                            if !seen.is_empty() && w.bm(&mut self.table_resid_hit, rpos.is_some()) {
                                let p = crate::engine::code_mtf_idx(w, &mut self.table_resid_mtf, rpos.unwrap_or(0), self.table_resid_seen.len());
                                residual = self.table_resid_seen.remove(p.min(self.table_resid_seen.len() - 1));
                            } else {
                                self.in_table_residual = true;
                                let r = w.trace("", "patch", |w| self.code_typed_patch(w, &mut residual, Some(tname)));
                                self.in_table_residual = false;
                                r?;
                                if self.table_resid_seen.len() >= 16 { self.table_resid_seen.pop(); }
                            }
                            self.table_resid_seen.insert(0, residual.clone());
                        }
                        // Both sides hold the object rebuilt from the row and the coded residual.
                        if let Some(row @ Value::Object(_)) = rules[ri].get(row_i) {
                            let v = if residual.is_null() { row.clone() } else { crate::view::apply_patch(row, &residual) };
                            if let Value::Object(tm) = v { objs[0] = tm; }
                        }
                        self.charge_copy(&Value::Object(objs[0].clone()), 1);
                        return Ok(());
                    }
                }
            }
            if tname == "Coding" && w.trace("", "vocabulary", |w| self.try_code_coding(w, &mut objs[0]))? {
                return Ok(());
            }
        }

        let src: Vec<Map<String, Value>> = objs.iter_mut().map(std::mem::take).collect();
        let is_resource = self.resolved.schema.obj.types[tidx].kind == TYPE_KIND_RESOURCE;
        let mut consumed: Vec<BTreeSet<String>> = vec![BTreeSet::new(); m];

        // Pack predictions (SPEC §3.6.8): the context of these objects is (resource type, path of
        // member names from the resource); a resource starts its own, a patch object has none.
        let pred_ctx: Option<(String, String)> = if is_resource {
            (rt_flag && self.pidx.has_rt(tname)).then(|| (tname.to_owned(), String::new()))
        } else { pred_in };
        let pred_group: Vec<(String, usize)> = pred_ctx.as_ref().and_then(|(rt, p)| self.pidx.group(rt, p)).map(<[_]>::to_vec).unwrap_or_default();
        // Rows that are entries of the card's Bundle have an entry position (`$entryIndexStr`).
        let entry_row = is_resource && rt_flag && self.entry_rows_depth == Some(self.depth);
        let marks = std::mem::take(&mut self.entry_indices);

        // `resourceType` of a resource type: one flag per object (whether it is present and names
        // this type); any other `resourceType` value is an ordinary extra member.
        if is_resource && rt_flag {
            let has_in: Vec<bool> = (0..m).map(|i| src.get(i).and_then(|o| o.get("resourceType")).and_then(Value::as_str) == Some(tname)).collect();
            let prev = self.rt_last.get(tname).copied().unwrap_or(true);
            let bm = self.rt_all_m.entry((tname.to_owned(), prev)).or_insert_with(|| BitModel::from_p0(if prev { 2000 } else { 63000 }, 16));
            let all = w.bm(bm, has_in.iter().all(|&b| b));
            self.rt_last.insert(tname.to_owned(), all);
            for i in 0..m {
                if all || w.bm(&mut self.rt_each_m, has_in[i]) {
                    consumed[i].insert("resourceType".into());
                    objs[i].insert("resourceType".into(), Value::String(tname.to_owned()));
                }
            }
        }
        let mut elems = self.resolved.schema.obj.types[tidx].elements.clone();
        // Each column group walks its schema elements: that work draws on the card budget too.
        self.count(elems.len() as u64 + 1);
        if self.corrupt { return Ok(()); }
        if m >= 2
            && self
                .resolved
                .prior
                .calendar_grid
                .as_ref()
                .and_then(|cg| cg.cohort_priors.get(tname))
                .is_some_and(|p| p.daily_set_mode)
        {
            elems.sort_by_key(|e| {
                u8::from(!e.types.iter().any(|t| self.resolved.schema.prim_kind(t).is_date_like()))
            });
        }

        self.pidx.order(&pred_group, &mut elems);
        let mut cohort_key: Option<String> = None;
        let mut cal_days: Option<Vec<i32>> = None;

        // Singleton key-mask MTF cache (predicts exact present-element mask in ~1 bit)
        let can_mtf = m == 1 && skip.is_empty() && (3..=128).contains(&elems.len());
        let mut enc_mask = 0u128;
        let mut enc_single: Vec<Option<(Value, usize)>> = Vec::new();
        if w.is_enc() && can_mtf {
            enc_single.reserve(elems.len());
            for (ei, elem) in elems.iter().enumerate() {
                if let Some((v, cti, jn)) = find_elem(&src[0], elem) {
                    consumed[0].insert(jn);
                    enc_mask |= 1u128 << ei;
                    enc_single.push(Some((v.clone(), cti.unwrap_or(0))));
                } else {
                    enc_single.push(None);
                }
            }
        }
        let mut mtf_hit_mask: Option<u128> = None;
        if can_mtf {
            if let Some((hit_bm, cache)) = self.key_mask_mtf.get_mut(&tidx) {
                if !cache.is_empty() {
                    let pos_in = if w.is_enc() {
                        cache.iter().position(|&mk| mk == enc_mask)
                    } else {
                        None
                    };
                    if w.bm(hit_bm, pos_in.is_some()) {
                        let p = if cache.len() == 1 {
                            0
                        } else if w.bit(pos_in == Some(0), 16000) {
                            0
                        } else if cache.len() == 2 {
                            1
                        } else {
                            1 + w.uniform(
                                pos_in.unwrap_or(1).saturating_sub(1) as u32,
                                (cache.len() - 1) as u32,
                            ) as usize
                        };
                        let mk = cache.remove(p);
                        cache.insert(0, mk);
                        mtf_hit_mask = Some(mk);
                    }
                }
            }
        }

        // Boilerplate element gate (skipped when singleton key-mask MTF already hit)
        let any_bp = if mtf_hit_mask.is_some() {
            true
        } else {
            let has_bp_def = elems
                .iter()
                .any(|e| !skip.contains(&e.name.as_str()) && e.is_boilerplate());
            if has_bp_def {
                let any_in = w.is_enc()
                    && elems.iter().enumerate().any(|(ei, e)| {
                        !skip.contains(&e.name.as_str())
                            && e.is_boilerplate()
                            && if can_mtf {
                                ((enc_mask >> ei) & 1) != 0
                            } else {
                                src.iter().any(|o| find_elem(o, e).is_some())
                            }
                    });
                let bp_key = if m == 1 {
                    ctx_hash(tname)
                } else {
                    ctx_hash(&format!("c:{tname}"))
                };
                let bm = self
                    .boilerplate_m
                    .entry(bp_key)
                    .or_insert_with(|| BitModel::from_p0(54000, 32));
                w.bm(bm, any_in)
            } else {
                true
            }
        };

        let mut coded_mask = 0u128;

        for (ei, elem) in elems.iter().enumerate() {
            if skip.contains(&elem.name.as_str()) {
                continue;
            }
            if let Some(hit_mask) = mtf_hit_mask {
                if ((hit_mask >> ei) & 1) == 0 {
                    continue;
                }
            } else if elem.is_boilerplate() && !any_bp {
                continue;
            }

            let path = format!("{tname}.{}", elem.name);
            let (pres_is, all_p, mut ctis, mut vals) = if m == 1 {
                let found = if w.is_enc() {
                    if can_mtf {
                        enc_single[ei].take()
                    } else {
                        find_elem(&src[0], elem).map(|(v, cti, jn)| {
                            consumed[0].insert(jn);
                            (v.clone(), cti.unwrap_or(0))
                        })
                    }
                } else {
                    None
                };
                if mtf_hit_mask.is_none()
                    && !w.kt(&mut self.pres_kt, ctx_hash(&format!("p:{path}")), found.is_some())
                {
                    continue;
                }
                if can_mtf {
                    coded_mask |= 1u128 << ei;
                }
                let (v, cti) = found.unwrap_or((Value::Null, 0));
                (vec![0usize], true, vec![cti], vec![v])
            } else {
                let (c_any, c_p) = (
                    ctx_hash(&format!("any:{path}")),
                    ctx_hash(&format!("p:{path}")),
                );
                let mut found: Vec<Option<(Value, usize)>> = Vec::with_capacity(m);
                if w.is_enc() {
                    for (i, o) in src.iter().enumerate() {
                        if let Some((v, cti, jn)) = find_elem(o, elem) {
                            consumed[i].insert(jn);
                            found.push(Some((v.clone(), cti.unwrap_or(0))));
                        } else {
                            found.push(None);
                        }
                    }
                }
                let n_pres_in = found.iter().filter(|x| x.is_some()).count();
                if !w.kt(&mut self.pres_kt, c_any, n_pres_in > 0) {
                    continue;
                }
                let all_p = w.kt(&mut self.pres_kt, c_p, n_pres_in == m);
                let mut pres_is = Vec::with_capacity(m);
                if all_p {
                    pres_is.extend(0..m);
                } else {
                    for i in 0..m {
                        if w.kt(
                            &mut self.pres_kt,
                            c_p ^ 1,
                            found.get(i).is_some_and(Option::is_some),
                        ) {
                            pres_is.push(i);
                        }
                    }
                }
                if pres_is.is_empty() {
                    continue;
                }
                let (ctis, vals) = pres_is
                    .iter()
                    .map(|&i| found.get_mut(i).and_then(Option::take).map_or((0, Value::Null), |(v, c)| (c, v)))
                    .unzip();
                (pres_is, all_p, ctis, vals)
            };

            w.check_input()?;
            // Every coded cell draws on the card budget (rows x present elements is the walk's work).
            self.count(pres_is.len() as u64);
            if self.corrupt { return Ok(()); }
            // Pack predictions for this member: per present row a candidate index or the escape;
            // rows that hit are done, the rest are coded as without the Pack.
            let pred_here: Vec<(usize, usize)> = if pred_group.is_empty() { Vec::new() } else {
                (0..elem.types.len().max(1)).filter_map(|ti| {
                    let jn = elem_jname(elem, ti);
                    pred_group.iter().find(|(n, _)| *n == jn).map(|&(_, c)| (ti, c))
                }).collect()
            };
            let mut hit = vec![false; pres_is.len()];
            if !pred_here.is_empty() {
                w.trace(&path, "prediction", |w| self.code_predictions(w, &pred_here, objs, &pres_is, &mut ctis, &mut vals, &mut hit, &marks, entry_row))?;
                if self.corrupt { return Ok(()); }
            }
            let any_hit = hit.iter().any(|&h| h);
            let (rest_is, mut rest_ctis, mut rest_vals): (Vec<usize>, Vec<usize>, Vec<Value>) = if any_hit {
                let mut ri = Vec::new(); let mut rc = Vec::new(); let mut rv = Vec::new();
                for (k, &i) in pres_is.iter().enumerate() {
                    if !hit[k] { ri.push(i); rc.push(ctis[k]); rv.push(std::mem::take(&mut vals[k])); }
                }
                (ri, rc, rv)
            } else { (pres_is.clone(), std::mem::take(&mut ctis), std::mem::take(&mut vals)) };
            if !rest_is.is_empty() {
                // The members' own context for what they contain (`meta` → `meta.profile`), set
                // once the column's choice types are coded.
                self.pred_parent = pred_ctx.clone().filter(|_| !self.pidx.is_empty());
                let r = self.code_elem_column(
                    w,
                    tname,
                    elem,
                    &path,
                    objs,
                    &rest_is,
                    all_p && !any_hit,
                    &mut rest_ctis,
                    &mut rest_vals,
                    cohort_key.as_deref(),
                    &mut cal_days,
                    &keys,
                );
                self.pred_ctx = None;
                self.pred_parent = None;
                r?;
            }
            if any_hit {
                let mut it = rest_ctis.into_iter().zip(rest_vals);
                for k in 0..pres_is.len() {
                    if !hit[k] { if let Some((c, v)) = it.next() { ctis[k] = c; vals[k] = v; } }
                }
            } else { ctis = rest_ctis; vals = rest_vals; }

            for ((&i, v), &ti) in pres_is.iter().zip(vals).zip(&ctis) {
                objs[i].insert(elem_jname(elem, ti), v);
            }
            if matches!(elem.name.as_str(), "code" | "medication" | "vaccineCode") {
                cohort_key = self.cal_cohort_key(objs);
            }
            if elem.name == "code" && elem.types.iter().any(|t| t == "CodeableConcept") {
                let vocab = &self.resolved.vocab;
                for &i in &pres_is {
                    let k = objs[i].get("code").and_then(|cc| consulting_key(coding_keys(vocab, cc), |k| k.split_once('|').is_some_and(|(s, c)| vocab.knows(s, c))));
                    if k.is_some() { keys[i] = k; }
                }
            }
        }

        if can_mtf && mtf_hit_mask.is_none() {
            let (_, cache) = self
                .key_mask_mtf
                .entry(tidx)
                .or_insert_with(|| (BitModel::from_p0(32768, 32), Vec::with_capacity(4)));
            if let Some(p) = cache.iter().position(|&mk| mk == coded_mask) {
                cache.remove(p);
            } else if cache.len() >= 4 {
                cache.pop();
            }
            cache.insert(0, coded_mask);
        }

        // FHIR primitive extensions (`_<elem>` objects, SPEC §4.5): the distinct names (an element
        // of this type by index, else text), which objects carry each, and the values as one
        // column of the schema's `Extension` type (`url` skipped), like an `extension` column.
        if let Some(&ext_tidx) = self.resolved.schema.type_by_name.get("Extension") {
            let mut names: Vec<String> = Vec::new();
            if w.is_enc() {
                for (i, o) in src.iter().enumerate() {
                    for (k, v) in o {
                        if k.starts_with('_') && !consumed[i].contains(k) && v.is_object() && !names.contains(k) { names.push(k.clone()); }
                    }
                }
            }
            if w.bit(!names.is_empty(), 64000) {
                let k = { let n_ = w.u64(&mut self.im, names.len().saturating_sub(1) as u64, 0); self.count(n_) } + 1;
                names.resize(k, String::new());
                for name in names.iter_mut() {
                    let el_in = if w.is_enc() {
                        elems.iter().enumerate().find_map(|(ei, e)| {
                            (0..e.types.len().max(1)).find(|&ti| name.get(1..) == Some(elem_jname(e, ti).as_str())).map(|ti| (ei, ti))
                        })
                    } else { None };
                    if w.bit(el_in.is_some(), 4096) {
                        let (ei_in, ti_in) = el_in.unwrap_or((0, 0));
                        let ei = w.uniform(ei_in as u32, elems.len().max(1) as u32) as usize;
                        let Some(e) = elems.get(ei) else { self.corrupt = true; return Ok(()); };
                        let ti = if e.is_choice() { w.uniform(ti_in as u32, e.types.len().max(1) as u32) as usize } else { 0 };
                        *name = format!("_{}", elem_jname(e, ti));
                    } else {
                        self.code_text(w, name);
                    }
                }
                for name in &names {
                    let has_in: Vec<bool> = src.iter().enumerate().map(|(i, o)| !consumed[i].contains(name) && o.get(name).is_some_and(Value::is_object)).collect();
                    let rows: Vec<usize> = if m == 1 { vec![0] }
                        else if w.bit(has_in.iter().all(|&b| b), 16000) { (0..m).collect() }
                        else {
                            let mut bm = BitModel::from_p0(40000, 32);
                            (0..m).filter(|&i| w.bm(&mut bm, has_in.get(i).copied().unwrap_or(false))).collect()
                        };
                    let mut vals: Vec<Map<String, Value>> = rows.iter().map(|&i| {
                        if w.is_enc() { consumed[i].insert(name.clone()); }
                        src.get(i).and_then(|o| o.get(name)).and_then(Value::as_object).cloned().unwrap_or_default()
                    }).collect();
                    self.code_column_group(w, "Extension", ext_tidx, &mut vals, &["url"])?;
                    for (&i, v) in rows.iter().zip(vals) { objs[i].insert(name.clone(), Value::Object(v)); }
                }
            }
        }

        // Unified lossless extra/unknown members (`resourceType` of a resource is the caller's)
        let mut exs: Vec<Option<Map<String, Value>>> = src
            .iter()
            .enumerate()
            .map(|(i, o)| {
                let ex: Map<String, Value> = o
                    .iter()
                    .filter(|(k, _)| !consumed[i].contains(*k))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                if ex.is_empty() {
                    None
                } else {
                    Some(ex)
                }
            })
            .collect();
        exs.resize(m, None);
        if w.bit(exs.iter().any(Option::is_some), if m == 1 { 63000 } else { 62000 }) {
            for (i, slot) in exs.iter_mut().enumerate() {
                if m == 1 || w.bit(slot.is_some(), 50000) {
                    self.code_raw_members(w, &mut objs[i], slot.take().unwrap_or_default());
                }
            }
        }
        Ok(())
    }

    /// Consult a member's candidates in choice-type and Pack order. The first
    /// exact match substitutes for the ordinary cell. No resolved candidates
    /// means no gate symbol and no update on either side.
    #[allow(clippy::too_many_arguments)]
    fn code_predictions(
        &mut self,
        w: &mut Wire<'_, '_>,
        pred: &[(usize, usize)],
        objs: &mut [Map<String, Value>],
        pres_is: &[usize],
        ctis: &mut [usize],
        vals: &mut [Value],
        hit: &mut [bool],
        marks: &[usize],
        entry_row: bool,
    ) -> Result<()> {
        let pidx = self.pidx;
        let specs: Vec<_> = pred.iter()
            .flat_map(|&(ti, c)| pidx.specs[c].iter().map(move |s| (ti, s)))
            .take(crate::predict::MAX_CANDIDATES).collect();
        self.count((specs.len() * pres_is.len()) as u64);
        if self.corrupt { return Ok(()); }
        let mut previous = 0;
        let mut candidates = Vec::with_capacity(specs.len());
        for (pos, &i) in pres_is.iter().enumerate() {
            let res = Value::Object(std::mem::take(&mut objs[i]));
            let env = crate::predict::PredEnv {
                idx: pidx, entry_types: &self.entry_types, tables: &self.resolved.tables, entry_row,
            };
            candidates.clear();
            for &(ti, spec) in &specs {
                if let Some(value) = crate::predict::resolve(spec, &res, &env) {
                    candidates.push((ti, value));
                }
            }
            if let Value::Object(mm) = res { objs[i] = mm; }
            let k = candidates.len();
            if k == 0 { continue; }
            #[cfg(feature = "encode")]
            let sym_in = if w.is_enc() {
                candidates.iter().position(|(ti, v)| {
                    *ti == ctis[pos] && self.pred_matches(v, &vals[pos], marks.get(i).copied())
                }).map_or(0, |j| j + 1)
            } else { 0 };
            #[cfg(not(feature = "encode"))]
            let sym_in = { let _ = marks; 0 };
            let key = (pred[0].1, k, if k > 1 { previous } else { 0 });
            let model = self.pred_models.entry(key).or_insert_with(|| crate::predict::PredictionModel::new(k));
            let kind = if sym_in == 0 { "prediction escape" } else { "prediction hit" };
            let sym = w.trace("", kind, |w| model.code(w, sym_in, #[cfg(feature = "encode")] &mut self.stats));
            previous = sym;
            if sym == 0 { continue; }
            let (ti, v) = candidates.swap_remove(sym - 1);
            if !self.charge_copy(&v, 1) { return Ok(()); }
            vals[pos] = v;
            ctis[pos] = ti;
            hit[pos] = true;
        }
        Ok(())
    }

    /// Encoder: does candidate `cand` (a Pass-1 value) stand for the input member `input`, its
    /// pools and prediction slots filled as `finalize` fills them?
    #[cfg(feature = "encode")]
    fn pred_matches(&self, cand: &Value, input: &Value, mark: Option<usize>) -> bool {
        let mut v = self.resolve_val(cand);
        let budget = crate::engine::Pools::new(&[], &[], crate::engine::CARD_ITEM_BUDGET);
        crate::predict::fill_slots(&mut v, mark, &self.enc_ids, &budget).is_ok() && canon_eq(&v, input)
    }

    /// One element column of a column group. While it is coded, `cur_key` is the series key of
    /// the column (the rows' common key, if any) or, per row, that row's key.
    #[allow(clippy::too_many_arguments)]
    fn code_elem_column(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        elem: &FhirElemDef,
        path: &str,
        objs: &[Map<String, Value>],
        pres_is: &[usize],
        all_p: bool,
        ctis: &mut [usize],
        vals: &mut [Value],
        cohort_key: Option<&str>,
        cal_days: &mut Option<Vec<i32>>,
        keys: &[Option<String>],
    ) -> Result<()> {
        let saved = self.cur_key.clone();
        let first = pres_is.first().and_then(|&i| keys.get(i)).cloned().flatten();
        self.cur_key = first.filter(|k| pres_is.iter().all(|&i| keys.get(i).and_then(Option::as_deref) == Some(k.as_str())));
        let kind = if path.ends_with(".reference") { "reference" } else { "member" };
        let r = w.trace(path, kind, |w| self.code_elem_column_inner(w, tname, elem, path, objs, pres_is, all_p, ctis, vals, cohort_key, cal_days, keys));
        self.cur_key = saved;
        r
    }

    #[allow(clippy::too_many_arguments)]
    fn code_elem_column_inner(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        elem: &FhirElemDef,
        path: &str,
        objs: &[Map<String, Value>],
        pres_is: &[usize],
        all_p: bool,
        ctis: &mut [usize],
        vals: &mut [Value],
        cohort_key: Option<&str>,
        cal_days: &mut Option<Vec<i32>>,
        keys: &[Option<String>],
    ) -> Result<()> {
        let np = vals.len();
        let m = objs.len();

        // 1. Choice type selection
        if elem.is_choice() {
            let n_ct = elem.types.len().max(1);
            if np == 1 {
                ctis[0] = w.sym(self.choice_m(path, n_ct), ctis[0]);
            } else if w.bit(ctis.iter().all(|&x| x == ctis[0]), 16000) {
                let c = w.sym(self.choice_m(path, n_ct), ctis[0]);
                ctis.fill(c);
            } else {
                for c in ctis.iter_mut() {
                    *c = w.sym(self.choice_m(path, n_ct), *c);
                }
            }
        }

        // The prediction context of what these values contain: the parent's path and this
        // member's JSON name (one choice type for the whole column, else none).
        if let Some((rt, p)) = self.pred_parent.take() {
            self.pred_ctx = ctis.first().copied().filter(|&t0| ctis.iter().all(|&t| t == t0)).map(|t0| {
                let jn = elem_jname(elem, t0);
                (rt, if p.is_empty() { jn } else { format!("{p}.{jn}") })
            });
        }

        // 2. All-equal column fast-path (np >= 2)
        if np >= 2 && w.bit(vals.iter().all(|v| canon_eq(v, &vals[0])), 32768) {
            if tname == "CodeableConcept" && elem.name == "text" {
                self.code_cc_text(w, &mut vals[0], &objs[pres_is[0]]);
            } else {
                let tn = elem.types.get(ctis[0]).map(String::as_str).unwrap_or("string");
                self.code_elem_val(w, &mut vals[0], elem, tn, path)?;
            }
            let first = vals[0].clone();
            if !self.charge_copy(&first, np - 1) { return Ok(()); }
            for v in &mut vals[1..] {
                *v = first.clone();
            }
            return Ok(());
        }

        let utype = ctis
            .first()
            .filter(|&&f| ctis.iter().all(|&x| x == f))
            .and_then(|&ti| elem.types.get(ti))
            .map(String::as_str);
        let col_complex_target = utype
            .filter(|&tn| tn != "Coding" && tn != "Resource" && !self.tidx.by_type.contains_key(tn))
            .and_then(|tn| self.resolved.schema.type_by_name.get(tn).map(|&i| (tn, i)));

        // 3. Columnar shredding (np >= 2)
        if np >= 2 {
            if elem.is_array() {
                // Uniform Extension[]-by-URL shredding at any nesting depth
                if utype == Some("Extension") {
                    if let Some(&ext_tidx) = self.resolved.schema.type_by_name.get("Extension") {
                        if self.try_code_extension_col(w, vals, ext_tidx)? {
                            return Ok(());
                        }
                    }
                }
                // Uniform nested BackboneElement / complex array slot-aligned + flattened shredding
                if let Some((tn, sub_tidx)) = col_complex_target {
                    if self.try_code_nested_array_col(w, tn, sub_tidx, vals)? {
                        return Ok(());
                    }
                }
            } else if let Some(tn) = utype {
                let pk = self.resolved.schema.prim_kind(tn);
                if pk.is_date_like() && np >= 4 {
                    if let Some(days) = w.trace("", "timestamp", |w| self.try_code_cal_col(w, vals, tname, cohort_key)) {
                        if all_p && days.len() == m {
                            *cal_days = Some(days);
                        }
                        return Ok(());
                    }
                } else if matches!(
                    tn,
                    "Quantity" | "Age" | "Duration" | "Count" | "Distance" | "SimpleQuantity"
                ) && np >= 3
                {
                    if self.try_code_qty_col(w, vals, tn)? {
                        return Ok(());
                    }
                } else if matches!(pk, PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt)
                    && np >= 3
                {
                    let ints_in: Option<Vec<i64>> =
                        if w.is_enc() { vals.iter().map(exact_i64).collect::<Option<Vec<_>>>().filter(|v| series_safe(v)) } else { None };
                    if w.bit(ints_in.is_some(), 4096) {
                        let mut ints = ints_in.unwrap_or_default();
                        w.trace("", "integer residuals", |w| code_int_series(w, &mut self.im, &mut ints, np, &[], &[]));
                        for (v, &iv) in vals.iter_mut().zip(&ints) {
                            *v = Value::Number(iv.into());
                        }
                        return Ok(());
                    }
                } else if pk == PrimKind::Boolean {
                    if w.bit(vals.iter().all(Value::is_boolean), 4096) {
                        let mut prev = 0usize;
                        for v in vals.iter_mut() {
                            let b = w.bm(&mut self.bool_m(path)[prev], v.as_bool().unwrap_or(false));
                            prev = ((prev << 1) | usize::from(b)) & 3;
                            *v = Value::Bool(b);
                        }
                        return Ok(());
                    }
                }
            }

            // Daily-set Markov matrix (when cohort prior has daily_set_mode && calendar days known)
            let is_ds_cohort = self.resolved.prior.calendar_grid.as_ref().is_some_and(|cg| {
                    cohort_key
                        .and_then(|k| cg.cohort_priors.get(k))
                        .or_else(|| cg.cohort_priors.get(tname))
                        .is_some_and(|p| p.daily_set_mode)
                });
            if is_ds_cohort && np == m {
                if let (Some(tn), Some(days)) = (utype, cal_days.as_ref()) {
                    if self.try_code_daily_set_col(w, elem, tn, path, vals, days)? {
                        return Ok(());
                    }
                }
            }

            // Repeated-value column dictionary (2..=32 distinct values across np >= 4 rows)
            if np >= 4 {
                if let Some(tn) = utype {
                    if self.try_code_dict_col(w, elem, tn, path, vals)? {
                        return Ok(());
                    }
                }
            }

            // Sequential prefix+int+suffix string/id/uri column (np >= 4)
            if !elem.is_array() && np >= 4 {
                if let Some(tn) = utype {
                    let pk = self.resolved.schema.prim_kind(tn);
                    if matches!(pk, PrimKind::Id | PrimKind::String | PrimKind::Uri)
                        && path != "SampledData.data"
                        && self.try_code_seq_str_col(w, vals)
                    {
                        return Ok(());
                    }
                }
            }

            // Recursive non-array complex/BackboneElement column shredding (np >= 4)
            if !elem.is_array() && np >= 4 {
                if let Some((tn, sub_tidx)) = col_complex_target {
                    if w.bit(vals.iter().all(Value::is_object), 16000) {
                        let mut sub_objs: Vec<Map<String, Value>> = vals
                            .iter_mut()
                            .map(|v| match std::mem::take(v) { Value::Object(o) => o, _ => Map::new() })
                            .collect();
                        self.row_keys = Some(pres_is.iter().map(|&i| keys.get(i).cloned().flatten()).collect());
                        self.code_column_group(w, tn, sub_tidx, &mut sub_objs, &[])?;
                        for (dst, sub_m) in vals.iter_mut().zip(sub_objs) {
                            *dst = Value::Object(sub_m);
                        }
                        return Ok(());
                    }
                }
            }
        }

        // 4. Per-row leaf / element fallback
        for ((&row_i, v), &ti) in pres_is.iter().zip(vals.iter_mut()).zip(ctis.iter()) {
            self.cur_key = keys.get(row_i).cloned().flatten();
            if tname == "CodeableConcept" && elem.name == "text" {
                self.code_cc_text(w, v, &objs[row_i]);
            } else {
                let tn = elem.types.get(ti).map(String::as_str).unwrap_or("string");
                self.code_elem_val(w, v, elem, tn, path)?;
            }
        }
        Ok(())
    }

    fn try_code_nested_array_col(
        &mut self,
        w: &mut Wire<'_, '_>,
        tn: &str,
        sub_tidx: usize,
        vals: &mut [Value],
    ) -> Result<bool> {
        let np = vals.len();
        let ok_in = w.is_enc()
            && vals
                .iter()
                .all(|v| v.as_array().is_some_and(|a| a.iter().all(Value::is_object)))
            && vals
                .iter()
                .map(|v| v.as_array().map_or(0, Vec::len))
                .sum::<usize>()
                >= 3;
        if !w.bit(ok_in, 16000) {
            return Ok(false);
        }
        let mut rows: Vec<Vec<Map<String, Value>>> = vals
            .iter_mut()
            .map(|v| match std::mem::take(v) {
                Value::Array(a) => a.into_iter().map(|x| match x { Value::Object(o) => o, _ => Map::new() }).collect(),
                _ => Vec::new(),
            })
            .collect();
        let mut lens: Vec<usize> = rows.iter().map(Vec::len).collect();
        let const_len = w.bit(w.is_enc() && lens.iter().all(|&l| l == lens[0]), 16000);
        if const_len {
            let k = { let n_ = w.u64(&mut self.im, lens[0].saturating_sub(1) as u64, 0); self.count(n_) } + 1;
            lens.fill(k);
        } else {
            let max_l_in = lens.iter().copied().max().unwrap_or(0);
            if w.bit(max_l_in <= 15, 16000) {
                let mx = w.uniform(max_l_in.min(15) as u32, 16) as usize;
                let mut lm = AdaptiveModel::uniform(mx + 1, 8);
                for l in &mut lens {
                    *l = w.sym(&mut lm, *l);
                }
            } else {
                for l in &mut lens {
                    *l = { let n_ = w.u64(&mut self.im, *l as u64, 0); self.count(n_) };
                }
            }
        }
        // A single constant length can expand across the whole group.
        let total = lens.iter().fold(0usize, |a, &b| a.saturating_add(b));
        if self.count(total as u64) != total {
            return Err(crate::Error::Format("nested rows exceed budget".into()));
        }
        for (row, &l) in rows.iter_mut().zip(&lens) {
            row.resize(l, Map::new());
        }
        let min_len = lens.iter().copied().min().unwrap_or(0);
        let prefix_slots = if const_len && min_len <= 16 {
            min_len
        } else if !const_len && (2..=8).contains(&min_len) {
            min_len
        } else {
            0
        };
        for s in 0..prefix_slots {
            let mut slot: Vec<Map<String, Value>> = rows.iter_mut().map(|r| std::mem::take(&mut r[s])).collect();
            self.code_column_group(w, tn, sub_tidx, &mut slot, &[])?;
            for (r, o) in rows.iter_mut().zip(slot) {
                r[s] = o;
            }
        }
        let mut tail_objs: Vec<Map<String, Value>> = Vec::new();
        for r in rows.iter_mut() {
            for o in r.iter_mut().skip(prefix_slots) {
                tail_objs.push(std::mem::take(o));
            }
        }
        if !tail_objs.is_empty() {
            self.code_cohort(w, tn, sub_tidx, &mut tail_objs, None, None)?;
        }
        let mut tail = tail_objs.into_iter();
        for (i, r) in rows.into_iter().enumerate().take(np) {
            let mut row: Vec<Value> = Vec::with_capacity(r.len());
            for (j, o) in r.into_iter().enumerate() {
                row.push(Value::Object(if j < prefix_slots { o } else { tail.next().unwrap_or_default() }));
            }
            vals[i] = Value::Array(row);
        }
        Ok(true)
    }

    fn try_code_daily_set_col(
        &mut self,
        w: &mut Wire<'_, '_>,
        elem: &FhirElemDef,
        tn: &str,
        path: &str,
        vals: &mut [Value],
        days: &[i32],
    ) -> Result<bool> {
        let day_groups = group_consecutive_days(days);
        let mut uniq: Vec<Value> = Vec::new();
        #[cfg(feature = "encode")]
        let mut idxs: Vec<usize> = Vec::new();
        #[cfg(not(feature = "encode"))]
        let idxs: Vec<usize> = Vec::new();
        #[cfg(feature = "encode")]
        let use_ds_in = {
            let mut ok_ds = false;
            if w.is_enc() {
                let mut ok_u = true;
                for v in vals.iter() {
                    if let Some(p) = uniq.iter().position(|u| canon_eq(u, v)) {
                        idxs.push(p);
                    } else {
                        uniq.push(v.clone());
                        idxs.push(uniq.len() - 1);
                        if uniq.len() > 32 {
                            ok_u = false;
                            break;
                        }
                    }
                }
                if ok_u && uniq.len() >= 2 && uniq.len() * 2 <= vals.len() {
                    if let Some(perm) = topo_order_daily_set(&day_groups, &idxs, uniq.len()) {
                        let mut inv = vec![0usize; perm.len()];
                        for (new_i, &old_i) in perm.iter().enumerate() {
                            inv[old_i] = new_i;
                        }
                        uniq = perm.iter().map(|&old_i| uniq[old_i].clone()).collect();
                        for x in &mut idxs {
                            *x = inv[*x];
                        }
                        let k = uniq.len();
                        let mut e_ds = RangeEncoder::new();
                        {
                            let mut sm = vec![BitModel::default(); k];
                            let mut w_ds = Wire::Enc(&mut e_ds);
                            for &(st, en) in &day_groups {
                                let mut row = vec![false; k];
                                for &ix in &idxs[st..en] {
                                    row[ix] = true;
                                }
                                code_daily_set_row_fixed_k(&mut w_ds, &mut row, k, en - st, &mut sm);
                            }
                        }
                        let c_ds = e_ds.finish().len();
                        let mut e_am = RangeEncoder::new();
                        {
                            let mut am = AdaptiveModel::uniform(k, 8);
                            let mut w_am = Wire::Enc(&mut e_am);
                            for &ix in &idxs {
                                w_am.sym(&mut am, ix);
                            }
                        }
                        ok_ds = c_ds <= e_am.finish().len();
                    }
                }
            }
            ok_ds
        };
        #[cfg(not(feature = "encode"))]
        let use_ds_in = false;
        if !w.bit(use_ds_in, 32768) {
            return Ok(false);
        }
        let k = w.uniform(uniq.len().saturating_sub(2) as u32, 31) as usize + 2;
        uniq.resize(k, Value::Null);
        for u in &mut uniq {
            self.code_elem_val(w, u, elem, tn, path)?;
        }
        let mut slot_models = vec![BitModel::default(); k];
        for &(st, en) in &day_groups {
            let mut row = vec![false; k];
            if w.is_enc() {
                for &ix in &idxs[st..en] {
                    row[ix] = true;
                }
            }
            code_daily_set_row_fixed_k(w, &mut row, k, en - st, &mut slot_models);
            let mut pos = st;
            for (si, &on) in row.iter().enumerate() {
                if on && pos < en {
                    if !self.charge_copy(&uniq[si], 1) { return Ok(true); }
                    vals[pos] = uniq[si].clone();
                    pos += 1;
                }
            }
        }
        Ok(true)
    }

    fn try_code_dict_col(
        &mut self,
        w: &mut Wire<'_, '_>,
        elem: &FhirElemDef,
        tn: &str,
        path: &str,
        vals: &mut [Value],
    ) -> Result<bool> {
        let np = vals.len();
        let mut uniq: Vec<Value> = Vec::new();
        let mut idxs: Vec<usize> = Vec::new();
        let mut ok_dict = false;
        if w.is_enc() {
            ok_dict = true;
            for v in vals.iter() {
                if let Some(p) = uniq.iter().position(|u| canon_eq(u, v)) {
                    idxs.push(p);
                } else {
                    uniq.push(v.clone());
                    idxs.push(uniq.len() - 1);
                    if uniq.len() > 32 || uniq.len() * 2 > np {
                        ok_dict = false;
                        break;
                    }
                }
            }
            if uniq.len() < 2 {
                ok_dict = false;
            }
        }
        if !w.bit(ok_dict, 32768) {
            return Ok(false);
        }
        let k = w.uniform(uniq.len().saturating_sub(2) as u32, 31) as usize + 2;
        uniq.resize(k, Value::Null);
        idxs.resize(np, 0);
        for u in &mut uniq {
            self.code_elem_val(w, u, elem, tn, path)?;
        }
        #[cfg(feature = "encode")]
        let use_mk_in = if w.is_enc() && k <= 8 && np >= 16 {
            let mut e0 = RangeEncoder::new();
            {
                let mut am = AdaptiveModel::uniform(k, 8);
                let mut w0 = Wire::Enc(&mut e0);
                for &ix in &idxs {
                    w0.sym(&mut am, ix);
                }
            }
            let mut e1 = RangeEncoder::new();
            {
                let mut mks = vec![AdaptiveModel::uniform(k, 8); k];
                let mut w1 = Wire::Enc(&mut e1);
                let mut prev = 0usize;
                for (i, &ix) in idxs.iter().enumerate() {
                    prev = if i == 0 {
                        w1.uniform(ix as u32, k as u32) as usize
                    } else {
                        w1.sym(&mut mks[prev], ix)
                    };
                }
            }
            e1.finish().len() < e0.finish().len()
        } else {
            false
        };
        #[cfg(not(feature = "encode"))]
        let use_mk_in = false;
        if k <= 8 && np >= 16 && w.bit(use_mk_in, 32768) {
            let mut mks = vec![AdaptiveModel::uniform(k, 8); k];
            let mut prev = 0usize;
            for i in 0..np {
                let idx = if i == 0 {
                    w.uniform(idxs[0] as u32, k as u32) as usize
                } else {
                    w.sym(&mut mks[prev], idxs[i])
                };
                prev = idx;
                if !self.charge_copy(&uniq[idx], 1) { return Ok(true); }
                vals[i] = uniq[idx].clone();
            }
        } else {
            let mut am = AdaptiveModel::uniform(k, 8);
            for i in 0..np {
                let idx = w.sym(&mut am, idxs[i]);
                if !self.charge_copy(&uniq[idx], 1) { return Ok(true); }
                vals[i] = uniq[idx].clone();
            }
        }
        Ok(true)
    }

    fn try_code_extension_col(
        &mut self,
        w: &mut Wire<'_, '_>,
        vals: &mut [Value],
        ext_tidx: usize,
    ) -> Result<bool> {
        let np = vals.len();
        let mut urls: Vec<String> = Vec::new();
        let mut counts: Vec<Vec<usize>> = Vec::new();
        let mut col_objs: Vec<Vec<Map<String, Value>>> = Vec::new();
        let mut perms: Vec<Vec<usize>> = Vec::new();
        let ok_in = if w.is_enc() {
            let mut ok = true;
            let mut total_items = 0usize;
            for v in vals.iter() {
                let Some(arr) = v.as_array() else {
                    ok = false;
                    break;
                };
                for item in arr {
                    let Some(m) = item.as_object() else {
                        ok = false;
                        break;
                    };
                    let Some(u) = m.get("url").and_then(Value::as_str) else {
                        ok = false;
                        break;
                    };
                    if !urls.iter().any(|x| x == u) {
                        urls.push(u.to_owned());
                        if urls.len() > 64 {
                            ok = false;
                            break;
                        }
                    }
                    total_items += 1;
                }
                if !ok {
                    break;
                }
            }
            if ok && !urls.is_empty() && total_items > urls.len() {
                let k = urls.len();
                counts = vec![vec![0usize; np]; k];
                col_objs = vec![Vec::new(); k];
                perms = Vec::with_capacity(np);
                for (i, v) in vals.iter().enumerate() {
                    let arr = v.as_array().unwrap();
                    let mut row_us: Vec<usize> = Vec::with_capacity(arr.len());
                    for item in arr {
                        let mut m = item.as_object().cloned().unwrap();
                        let u_str = m
                            .remove("url")
                            .and_then(|x| x.as_str().map(ToOwned::to_owned))
                            .unwrap_or_default();
                        let ui = urls.iter().position(|x| x == &u_str).unwrap();
                        counts[ui][i] += 1;
                        col_objs[ui].push(m);
                        row_us.push(ui);
                    }
                    let mut u_base = vec![0usize; k];
                    let mut acc = 0usize;
                    for u in 0..k {
                        u_base[u] = acc;
                        acc += counts[u][i];
                    }
                    let mut u_seen = vec![0usize; k];
                    let mut perm_i = Vec::with_capacity(row_us.len());
                    for ui in row_us {
                        perm_i.push(u_base[ui] + u_seen[ui]);
                        u_seen[ui] += 1;
                    }
                    perms.push(perm_i);
                }
                true
            } else {
                false
            }
        } else {
            false
        };

        if !w.bit(ok_in, 16000) {
            return Ok(false);
        }

        let k = { let n_ = w.u64(&mut self.im, urls.len().saturating_sub(1) as u64, 0); self.count(n_) } + 1;
        urls.resize(k, String::new());
        counts.resize(k, vec![0usize; np]);
        col_objs.resize(k, Vec::new());

        // Code the k distinct extension URLs once (factoring shared prefix when >= 2 non-exact URLs)
        if k == 1 {
            self.code_uri(w, &mut urls[0]);
        } else {
            let pfx_in = if w.is_enc()
                && urls
                    .iter()
                    .filter(|u| !self.resolved.vocab.exact_uri_idx.contains_key(u.as_str()))
                    .count()
                    >= 2
            {
                common_url_prefix(&urls)
            } else {
                None
            };
            if w.bit(pfx_in.is_some(), 32768) {
                let mut pfx = pfx_in.unwrap_or_default();
                let sufs_in: Vec<String> = urls.iter().map(|u| u.get(pfx.len()..).unwrap_or("").to_owned()).collect();
                self.code_uri(w, &mut pfx);
                for (u, suf_in) in urls.iter_mut().zip(sufs_in) {
                    let mut suf = suf_in;
                    self.code_text(w, &mut suf);
                    *u = format!("{pfx}{suf}");
                }
            } else {
                for u in &mut urls {
                    self.code_uri(w, u);
                }
            }
        }

        // Per-URL per-row occurrence counts
        let any_dup = w.bit(
            w.is_enc() && counts.iter().any(|r| r.iter().any(|&c| c > 1)),
            56000,
        );
        for u in 0..k {
            let u_dup = any_dup && w.bit(w.is_enc() && counts[u].iter().any(|&c| c > 1), 48000);
            if !u_dup {
                if w.bit(w.is_enc() && counts[u].iter().all(|&c| c == 1), 32768) {
                    counts[u].fill(1);
                } else {
                    let mut bm = BitModel::default();
                    for i in 0..np {
                        counts[u][i] = usize::from(w.bm(&mut bm, counts[u][i] > 0));
                    }
                }
            } else {
                let mut pres_bm = BitModel::default();
                let mut one_bm = BitModel::from_p0(16000, 32);
                let mut cim = IntModel::new();
                for i in 0..np {
                    if w.bm(&mut pres_bm, counts[u][i] > 0) {
                        if w.bm(&mut one_bm, counts[u][i] == 1) {
                            counts[u][i] = 1;
                        } else {
                            counts[u][i] =
                                { let n_ = w.u64(&mut cim, counts[u][i].saturating_sub(2) as u64, 0); self.count(n_) }
                                    + 2;
                        }
                    } else {
                        counts[u][i] = 0;
                    }
                }
            }
        }

        // Uniform recursive shredding per URL (with `url` elided)
        for u in 0..k {
            let cnt_u: usize = counts[u].iter().sum();
            if cnt_u == 0 {
                col_objs[u].clear();
                continue;
            }
            col_objs[u].resize(cnt_u, Map::new());
            self.code_column_group(w, "Extension", ext_tidx, &mut col_objs[u], &["url"])?;
            for m in &mut col_objs[u] {
                m.insert("url".into(), Value::String(urls[u].clone()));
            }
        }

        // 1-bit canonical order fast-path + exact Lehmer permutation when non-canonical
        let all_canon = w.bit(
            w.is_enc()
                && perms
                    .iter()
                    .all(|p| p.iter().enumerate().all(|(a, &b)| a == b)),
            8000,
        );
        perms.resize(np, Vec::new());
        let mut out_perms: Vec<Vec<usize>> = vec![Vec::new(); np];
        if !all_canon {
            for i in 0..np {
                let rlen: usize = (0..k).map(|u| counts[u][i]).sum();
                if rlen < 2 {
                    continue;
                }
                let row_canon = w.bit(
                    w.is_enc() && perms[i].iter().enumerate().all(|(a, &b)| a == b),
                    16000,
                );
                if !row_canon {
                    let mut avail: Vec<usize> = (0..rlen).collect();
                    let mut p_out = Vec::with_capacity(rlen);
                    for pos in 0..rlen {
                        let pick_in = if w.is_enc() {
                            avail.iter().position(|&x| x == perms[i][pos]).unwrap_or(0)
                        } else {
                            0
                        };
                        let pick = if avail.len() > 1 {
                            w.uniform(pick_in as u32, avail.len() as u32) as usize
                        } else {
                            0
                        };
                        p_out.push(avail.remove(pick));
                    }
                    out_perms[i] = p_out;
                }
            }
        }

        let mut u_cur = vec![0usize; k];
        for i in 0..np {
            let mut canon_items: Vec<Map<String, Value>> = Vec::new();
            for u in 0..k {
                for _ in 0..counts[u][i] {
                    canon_items.push(col_objs[u].get(u_cur[u]).cloned().unwrap_or_default());
                    u_cur[u] += 1;
                }
            }
            let out_arr = if out_perms[i].len() == canon_items.len() && !canon_items.is_empty() {
                out_perms[i]
                    .iter()
                    .map(|&ci| Value::Object(canon_items[ci].clone()))
                    .collect()
            } else {
                canon_items.into_iter().map(Value::Object).collect()
            };
            vals[i] = Value::Array(out_arr);
        }
        Ok(true)
    }

    pub(crate) fn code_elem_val(
        &mut self,
        w: &mut Wire<'_, '_>,
        val: &mut Value,
        elem: &FhirElemDef,
        tn: &str,
        path: &str,
    ) -> Result<()> {
        if self.corrupt { return Ok(()); }
        if !elem.is_array() {
            return self.code_single(w, val, elem, tn, path);
        }
        if !w.bit(val.is_array(), 1024) {
            self.code_raw(w, val);
            return Ok(());
        }
        let mut arr = match std::mem::take(val) { Value::Array(a) => a, _ => Vec::new() };
        let bm = self
            .arr_len1_m
            .entry(ctx_hash(path))
            .or_insert_with(|| BitModel::from_p0(8000, 32));
        let is_one = w.bm(bm, arr.len() == 1);
        let n = if is_one {
            1
        } else {
            { let n_ = w.u64(&mut self.im, arr.len() as u64, 1); self.count(n_) }
        };
        if n >= 2 && tn == "Reference" && !self.bundle_refs.is_empty() {
            let ref_idxs: Option<Vec<(usize, bool)>> = if w.is_enc() {
                arr.iter()
                    .map(|it| {
                        let m = it.as_object()?;
                        if m.len() != 1 {
                            return None;
                        }
                        self.find_bundle_ref(m.get("reference")?.as_str()?)
                    })
                    .collect()
            } else {
                None
            };
            if w.bit(ref_idxs.is_some(), 16000) {
                let refs_in = ref_idxs.unwrap_or_default();
                let idxs_in: Vec<usize> = refs_in.iter().map(|x| x.0).collect();
                let is_contig_in = w.is_enc() && idxs_in.windows(2).all(|x| x[1] == x[0] + 1);
                let lim = self.bundle_refs.len() as u32;
                let mut out_idxs = Vec::with_capacity(n);
                if w.bit(is_contig_in, 16000) {
                    let st = w.uniform(idxs_in.first().copied().unwrap_or(0) as u32, lim) as usize;
                    for i in 0..n {
                        out_idxs.push(st + i);
                    }
                } else {
                    let mut prev =
                        w.uniform(idxs_in.first().copied().unwrap_or(0) as u32, lim) as usize;
                    out_idxs.push(prev);
                    for i in 1..n {
                        let d = w.int(
                            &mut self.im,
                            idxs_in.get(i).copied().unwrap_or(0) as i64 - prev as i64 - 1,
                            0,
                        );
                        prev = (prev as i64 + 1 + d).max(0) as usize;
                        out_idxs.push(prev);
                    }
                }
                let mut out = Vec::with_capacity(n);
                for (k, i) in out_idxs.into_iter().enumerate() {
                    let tail = self.code_ref_form(w, i, refs_in.get(k).is_some_and(|x| x.1));
                    let mut m = Map::new();
                    m.insert("reference".into(), Value::String(self.bundle_ref_string(i, tail)));
                    out.push(Value::Object(m));
                }
                *val = Value::Array(out);
                return Ok(());
            }
        }
        let complex_arr_tidx = (n >= 3
            && tn != "Coding"
            && tn != "Reference"
            && tn != "Resource"
            && !self.tidx.by_type.contains_key(tn))
        .then(|| self.resolved.schema.type_by_name.get(tn).copied())
        .flatten();
        if let Some(sub_tidx) = complex_arr_tidx {
            let all_obj = w.is_enc() && arr.iter().all(Value::is_object);
            if w.bit(all_obj, 4096) {
                let mut sub_objs: Vec<Map<String, Value>> = arr
                    .into_iter()
                    .map(|v| match v { Value::Object(o) => o, _ => Map::new() })
                    .collect();
                sub_objs.resize(n, Map::new());
                self.code_cohort(w, tn, sub_tidx, &mut sub_objs, None, None)?;
                *val = Value::Array(sub_objs.into_iter().map(Value::Object).collect());
                return Ok(());
            }
        }
        arr.resize(n, Value::Null);
        for item in &mut arr {
            self.code_single(w, item, elem, tn, path)?;
        }
        *val = Value::Array(arr);
        Ok(())
    }

    /// Encoder: the entry a reference string names (SPEC §4.5 reference folding): its identity
    /// (`fullUrl`, or `resource:{i}` without one) or, for an absolute `http(s)` fullUrl, its
    /// `Type/id` tail (`true`).
    fn find_bundle_ref(&self, s: &str) -> Option<(usize, bool)> {
        (0..self.bundle_refs.len()).find_map(|i| {
            if self.view_eq(&self.bundle_refs[i], s) { Some((i, false)) }
            else if self.bundle_tails.get(i).and_then(Option::as_deref).is_some_and(|t| self.view_eq(t, s)) { Some((i, true)) }
            else { None }
        })
    }

    /// Which form of entry `idx`'s identity a folded reference uses; coded only when the entry has
    /// a `Type/id` tail.
    fn code_ref_form(&mut self, w: &mut Wire<'_, '_>, idx: usize, tail_in: bool) -> bool {
        if self.bundle_tails.get(idx).and_then(Option::as_ref).is_none() { return false; }
        w.bm(&mut self.ref_form_m, tail_in)
    }

    fn bundle_ref_string(&self, idx: usize, tail: bool) -> String {
        if tail { self.bundle_tails.get(idx).cloned().flatten().unwrap_or_default() }
        else { self.bundle_refs.get(idx).cloned().unwrap_or_default() }
    }

    pub(crate) fn code_single(
        &mut self,
        w: &mut Wire<'_, '_>,
        val: &mut Value,
        elem: &FhirElemDef,
        tn: &str,
        path: &str,
    ) -> Result<()> {
        if self.corrupt { return Ok(()); }
        if self.resolved.schema.is_primitive(tn) {
            let pk = self.resolved.schema.prim_kind(tn);
            let typed_ok = match pk {
                PrimKind::Boolean => val.is_boolean(),
                PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => exact_i64(val).is_some(),
                PrimKind::Decimal => parse_dec(val).is_some(),
                _ => val.is_string(),
            };
            if !w.bit(typed_ok, 1024) {
                self.code_raw(w, val);
                return Ok(());
            }
            match pk {
                PrimKind::Boolean => {
                    let b = w.bit(val.as_bool().unwrap_or(false), 32768);
                    *val = Value::Bool(b);
                }
                PrimKind::Code => {
                    let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                    if let Some(vs) = elem
                        .vs_idx
                        .and_then(|i| self.resolved.schema.obj.valuesets.get(i as usize))
                    {
                        let codes = vs.codes.clone();
                        let ci_in = self.resolved.schema.vs_lookup[elem.vs_idx.unwrap() as usize]
                            .get(&s)
                            .copied()
                            .unwrap_or(codes.len());
                        let ci = w.sym(self.enum_m(path, &codes), ci_in);
                        if ci < codes.len() {
                            s = codes[ci].clone();
                        } else {
                            self.code_text(w, &mut s);
                        }
                    } else {
                        self.code_text(w, &mut s);
                    }
                    *val = Value::String(s);
                }
                PrimKind::Integer | PrimKind::PositiveInt | PrimKind::UnsignedInt => {
                    let i = w.int(&mut self.im, exact_i64(val).unwrap_or(0), 2);
                    *val = Value::Number(i.into());
                }
                PrimKind::Decimal => {
                    let (m_in, s_in) = parse_dec(val).unwrap_or((0, 0));
                    let mut s = w.uniform(u32::from(s_in.min(6)), 7) as u8;
                    if s == 6 {
                        s = 6 + w.uniform(u32::from(s_in.saturating_sub(6)), 13) as u8;
                    }
                    let m = w.int(&mut self.im, m_in, 2);
                    *val = fmt_dec(m, s);
                }
                pk if pk.is_date_like() => {
                    w.trace("", "timestamp", |w| self.code_single_date(w, val));
                }
                pk if pk.is_uri_like() => {
                    let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                    self.code_uri(w, &mut s);
                    *val = Value::String(s);
                }
                _ => {
                    let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                    if path == "Reference.reference" && !self.bundle_refs.is_empty() {
                        let found = if w.is_enc() { self.find_bundle_ref(&s) } else { None };
                        let rpos = found.map(|x| x.0);
                        if w.bit(rpos.is_some(), 8000) {
                            let idx = if w.bit(rpos == Some(0), 24000) {
                                0
                            } else if w.bit(rpos == self.last_ref, 24000) {
                                self.last_ref.unwrap_or(0)
                            } else if w.bit(
                                self.last_ref.is_some_and(|l| rpos == Some(l + 1)),
                                48000,
                            ) {
                                self.last_ref.unwrap_or(0) + 1
                            } else {
                                w.uniform(
                                    rpos.unwrap_or(0) as u32,
                                    self.bundle_refs.len() as u32,
                                ) as usize
                            };
                            self.last_ref = Some(idx);
                            let tail = self.code_ref_form(w, idx, found.is_some_and(|x| x.1));
                            *val = Value::String(self.bundle_ref_string(idx, tail));
                            return Ok(());
                        }
                    }
                    if path == "SampledData.data" && w.trace("", "waveform", |w| self.try_code_sampled_data(w, &mut s)) {
                        *val = Value::String(s);
                        return Ok(());
                    }
                    self.code_text(w, &mut s);
                    *val = Value::String(s);
                }
            }
            return Ok(());
        }

        let sub_tidx_in = val.as_object().and_then(|om| {
            if tn == "Resource" {
                om.get("resourceType")
                    .and_then(Value::as_str)
                    .and_then(|rt| self.resolved.schema.resource_idx.get(rt).copied())
                    .map(|_| 0)
            } else {
                self.resolved.schema.type_by_name.get(tn).copied()
            }
        });
        if !w.bit(sub_tidx_in.is_some(), 1024) {
            self.code_raw(w, val);
            return Ok(());
        }
        let (sub_tidx, rt_opt) = if tn == "Resource" {
            let ri_in = val
                .as_object()
                .and_then(|o| o.get("resourceType"))
                .and_then(Value::as_str)
                .and_then(|r| self.resolved.schema.resource_idx.get(r).copied())
                .unwrap_or(0);
            let ri = w.sym(&mut self.rt_m, ri_in);
            let rt = self.resolved.schema.resource_names.get(ri).cloned().ok_or_else(|| crate::Error::Format("bad contained rt".into()))?;
            (self.resolved.schema.type_by_name[&rt], Some(rt))
        } else {
            (self.resolved.schema.type_by_name[tn], None)
        };
        let mut m = match std::mem::take(val) { Value::Object(o) => o, _ => Map::new() };
        let _ = rt_opt;
        self.code_single_obj(w, &mut m, sub_tidx)?;
        *val = Value::Object(m);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Schema & Cohort Helpers
// ---------------------------------------------------------------------------

pub(crate) fn find_elem<'a>(
    obj: &'a Map<String, Value>,
    elem: &FhirElemDef,
) -> Option<(&'a Value, Option<usize>, String)> {
    if elem.is_choice() {
        for (ti, tn) in elem.types.iter().enumerate() {
            let jn = CompiledSchema::choice_json_name(&elem.name, tn);
            if let Some(v) = obj.get(&jn) {
                return Some((v, Some(ti), jn));
            }
        }
        None
    } else {
        obj.get(&elem.name).map(|v| (v, None, elem.name.clone()))
    }
}

pub(crate) fn elem_jname(elem: &FhirElemDef, ti: usize) -> String {
    if elem.is_choice() {
        CompiledSchema::choice_json_name(
            &elem.name,
            elem.types.get(ti).map(String::as_str).unwrap_or("String"),
        )
    } else {
        elem.name.clone()
    }
}

pub(crate) fn primary_cc_elem(schema: &CompiledSchema, tidx: usize) -> Option<&FhirElemDef> {
    schema.obj.types[tidx].elements.iter().find(|e| {
        matches!(e.name.as_str(), "code" | "medication" | "vaccineCode")
            && e.types.iter().any(|t| t == "CodeableConcept")
    })
}

/// The `system|code` keys of a CodeableConcept's codings, in order, with each system written as
/// its canonical URI when it is a vocabulary alias (a missing part is the empty string).
pub(crate) fn coding_keys(vocab: &CompiledVocab, cc: &Value) -> Vec<String> {
    cc.get("coding").and_then(Value::as_array).map_or_else(Vec::new, |a| a.iter().map(|c| {
        let sys = c.get("system").and_then(Value::as_str).unwrap_or("");
        format!("{}|{}", vocab.canonical_uri(sys), c.get("code").and_then(Value::as_str).unwrap_or(""))
    }).collect())
}

/// Among a CodeableConcept's coding keys, the first that `known` accepts, else the first (SPEC
/// §3.3 "consulting coding"). `None` without codings.
pub(crate) fn consulting_key(keys: Vec<String>, known: impl Fn(&str) -> bool) -> Option<String> {
    let pos = keys.iter().position(|k| known(k)).unwrap_or(0);
    keys.into_iter().nth(pos)
}

/// The primary CodeableConcept of a resource (`code`, `medicationCodeableConcept`, `vaccineCode`).
pub(crate) fn primary_cc(obj: &Map<String, Value>) -> Option<&Value> {
    obj.get("code").or_else(|| obj.get("medicationCodeableConcept")).or_else(|| obj.get("vaccineCode"))
}

/// Sub-cohort key of a resource: the consulting coding of its primary CodeableConcept, consulting
/// the vocabulary (encoder-side grouping only; the grouping itself is coded).
pub(crate) fn primary_code_key(vocab: &CompiledVocab, obj: &Map<String, Value>) -> String {
    primary_cc(obj).and_then(|cc| consulting_key(coding_keys(vocab, cc), |k| {
        k.split_once('|').is_some_and(|(s, c)| vocab.knows(s, c))
    })).unwrap_or_default()
}

pub(crate) fn should_subgroup(
    schema: &CompiledSchema,
    vocab: &CompiledVocab,
    tidx: usize,
    objs: &[Map<String, Value>],
) -> bool {
    let m = objs.len();
    if m < 4 || primary_cc_elem(schema, tidx).is_none() {
        return false;
    }
    let ks: BTreeSet<String> = objs.iter().map(|o| primary_code_key(vocab, o)).collect();
    ks.len() >= 2 && ks.len() * 2 <= m
}

#[cfg(feature = "encode")]
/// Order sub-cohort keys topologically from observed same-day precedence (falls back to first-appearance on cycle).
pub(crate) fn compute_topo_korder(
    schema: &CompiledSchema,
    vocab: &CompiledVocab,
    objs: &[Map<String, Value>],
    idxs: &[usize],
    entries: &[Value],
) -> Vec<String> {
    let mut korder: Vec<String> = Vec::new();
    let mut sub_of: Vec<usize> = Vec::with_capacity(objs.len());
    for o in objs {
        let k = primary_code_key(vocab, o);
        let pos = korder.iter().position(|x| x == &k).unwrap_or_else(|| {
            korder.push(k);
            korder.len() - 1
        });
        sub_of.push(pos);
    }
    let k = korder.len();
    if k <= 1 || k > 64 {
        return korder;
    }
    let mut by_day: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (&oi, &sg) in idxs.iter().zip(&sub_of) {
        if let Some(d) = extract_generic_date(schema, &entries[oi]["resource"]) {
            by_day
                .entry(d.get(..d.len().min(10)).unwrap_or(d).to_owned())
                .or_default()
                .push(sg);
        }
    }
    let mut adj = vec![vec![false; k]; k];
    let mut indeg = vec![0usize; k];
    for seq in by_day.values() {
        for a in 0..seq.len() {
            for b in (a + 1)..seq.len() {
                let (u, v) = (seq[a], seq[b]);
                if u != v && !adj[u][v] {
                    adj[u][v] = true;
                    indeg[v] += 1;
                }
            }
        }
    }
    let mut out = Vec::with_capacity(k);
    let mut used = vec![false; k];
    for _ in 0..k {
        let Some(next) = (0..k).find(|&u| !used[u] && indeg[u] == 0) else {
            return korder;
        };
        used[next] = true;
        out.push(korder[next].clone());
        for v in 0..k {
            if adj[next][v] {
                indeg[v] -= 1;
            }
        }
    }
    out
}

pub(crate) fn extract_generic_date<'a>(schema: &CompiledSchema, res: &'a Value) -> Option<&'a str> {
    let om = res.as_object()?;
    let rt = om.get("resourceType")?.as_str()?;
    let &tidx = schema.type_by_name.get(rt)?;
    for elem in &schema.obj.types[tidx].elements {
        if elem
            .types
            .iter()
            .any(|t| schema.prim_kind(t).is_date_like() || t == "Period")
        {
            if let Some((v, _, _)) = find_elem(om, elem) {
                if let Some(s) = v.as_str() {
                    return Some(s);
                }
                if let Some(s) = v.get("start").and_then(Value::as_str) {
                    return Some(s);
                }
            }
        }
    }
    None
}

fn group_consecutive_days(days: &[i32]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < days.len() {
        let mut j = i + 1;
        while j < days.len() && days[j] == days[i] {
            j += 1;
        }
        out.push((i, j));
        i = j;
    }
    out
}

#[cfg(feature = "encode")]
fn topo_order_daily_set(
    day_groups: &[(usize, usize)],
    idxs: &[usize],
    k: usize,
) -> Option<Vec<usize>> {
    let mut adj = vec![vec![false; k]; k];
    let mut indeg = vec![0usize; k];
    for &(st, en) in day_groups {
        let slice = &idxs[st..en];
        for a in 0..slice.len() {
            for b in (a + 1)..slice.len() {
                let (u, v) = (slice[a], slice[b]);
                if u == v {
                    return None;
                }
                if !adj[u][v] {
                    adj[u][v] = true;
                    indeg[v] += 1;
                }
            }
        }
    }
    let mut out = Vec::with_capacity(k);
    let mut used = vec![false; k];
    for _ in 0..k {
        let next = (0..k).find(|&u| !used[u] && indeg[u] == 0)?;
        used[next] = true;
        out.push(next);
        for v in 0..k {
            if adj[next][v] {
                indeg[v] -= 1;
            }
        }
    }
    Some(out)
}

fn common_url_prefix(urls: &[String]) -> Option<String> {
    if urls.len() < 2 {
        return None;
    }
    let b0 = urls[0].as_bytes();
    let mut lcp = b0.len();
    for u in &urls[1..] {
        let ub = u.as_bytes();
        let lim = lcp.min(ub.len());
        let mut i = 0;
        while i < lim && b0[i] == ub[i] {
            i += 1;
        }
        lcp = i;
    }
    while lcp > 0 && !urls[0].is_char_boundary(lcp) {
        lcp -= 1;
    }
    let cut = urls[0][..lcp]
        .rfind(|c| matches!(c, '/' | '-' | ':' | '#'))
        .map(|p| p + 1)
        .unwrap_or(0);
    if cut >= 8 {
        Some(urls[0][..cut].to_owned())
    } else {
        None
    }
}
