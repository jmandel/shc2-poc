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
use crate::Result;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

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
            return self.code_column_group(w, tname, tidx, objs, None);
        }
        let has_code = primary_cc_elem(&self.resolved.schema, tidx).is_some();
        let sub_in = has_code && w.is_enc() && should_subgroup(&self.resolved.schema, tidx, objs);
        if has_code && m >= 4 && w.bit(sub_in, 32768) {
            // Encoder-only analysis: which subgroup each input object goes to.
            let mut korder: Vec<String> = Vec::new();
            let mut assign = vec![0usize; m];
            if w.is_enc() {
                if let Some(pk) = pref_korder {
                    korder = pk.to_vec();
                }
                for (i, o) in objs.iter().enumerate() {
                    let k = primary_code_key(o);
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
            for grp in &mut groups {
                self.code_column_group(w, tname, tidx, grp, None)?;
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
        self.code_column_group(w, tname, tidx, objs, None)
    }

    /// Convenience wrapper for coding a single typed object through the unified shredder.
    pub(crate) fn code_single_obj(
        &mut self,
        w: &mut Wire<'_, '_>,
        obj: &mut Map<String, Value>,
        tidx: usize,
    ) -> Result<()> {
        let tname = self.resolved.schema.obj.types[tidx].name.clone();
        self.code_column_group(w, &tname, tidx, std::slice::from_mut(obj), None)
    }

    /// The calendar cohort key of a cohort, read from its Pass-1 view: among the codings of the
    /// first object's primary CodeableConcept, the first `system|code` that is a key of
    /// `calendar_grid.cohort_priors` or the `cond_on_cohort` of one; else that of `coding[0]`.
    /// Literal (Pass-2) code text is an opaque slot in the view on both sides, so it simply
    /// matches nothing.
    pub(crate) fn cal_cohort_key(&self, objs: &[Map<String, Value>]) -> Option<String> {
        if !self.cfg.use_prior {
            return None;
        }
        let cg = self.resolved.prior.calendar_grid.as_ref()?;
        let o = objs.first()?;
        let cc = o.get("code").or_else(|| o.get("medicationCodeableConcept")).or_else(|| o.get("vaccineCode"))?;
        let keys: Vec<String> = cc.get("coding")?.as_array()?.iter().map(|c| {
            format!(
                "{}|{}",
                c.get("system").and_then(Value::as_str).unwrap_or(""),
                c.get("code").and_then(Value::as_str).unwrap_or("")
            )
        }).collect();
        keys.iter()
            .find(|k| cg.cohort_priors.contains_key(k.as_str()) || cg.cohort_priors.values().any(|p| p.cond_on_cohort.as_deref() == Some(k.as_str())))
            .or_else(|| keys.first())
            .cloned()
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
        skip_elem: Option<&str>,
    ) -> Result<()> {
        // Once a card is known corrupt nothing more is decoded; the result is an error.
        let rt_flag = !std::mem::take(&mut self.patch_no_rt);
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
        self.depth += 1;
        let r = self.code_column_group_at_depth(w, tname, tidx, objs, skip_elem, rt_flag);
        self.depth -= 1;
        r
    }

    fn code_column_group_at_depth(
        &mut self,
        w: &mut Wire<'_, '_>,
        tname: &str,
        tidx: usize,
        objs: &mut [Map<String, Value>],
        skip_elem: Option<&str>,
        rt_flag: bool,
    ) -> Result<()> {
        let m = objs.len();

        // Singleton TableRule & VocabObj Coding fast-paths
        if m == 1 && skip_elem.is_none() {
            if self.cfg.use_table && !self.in_table_residual {
                if let Some(rules) = self.tidx.by_type.get(tname) {
                    #[cfg(feature = "encode")]
                    let hit = if w.is_enc() { self.tidx.find(tname, &Value::Object(objs[0].clone())) } else { None };
                    #[cfg(not(feature = "encode"))]
                    let hit: Option<(usize, usize, Value)> = None;
                    if w.bit(hit.is_some(), 48000) {
                        let (ri_in, row_in, mut residual) = hit.unwrap_or((0, 0, Value::Null));
                        let ri = w.uniform(ri_in as u32, rules.len() as u32) as usize;
                        let row_i = w.uniform(row_in as u32, rules[ri].len() as u32) as usize;
                        // Residual (SPEC §3.5): the object is `apply_residual(row, residual)`.
                        if w.bit(!residual.is_null(), 60000) {
                            self.in_table_residual = true;
                            let r = self.code_typed_patch(w, &mut residual, Some(tname));
                            self.in_table_residual = false;
                            r?;
                        }
                        if !w.is_enc() {
                            if let Some(row @ Value::Object(_)) = rules[ri].get(row_i) {
                                let v = if residual.is_null() { row.clone() } else { crate::table::apply_residual(row, &residual) };
                                if let Value::Object(tm) = v { objs[0] = tm; }
                            }
                        }
                        self.charge_copy(&Value::Object(objs[0].clone()), 1);
                        return Ok(());
                    }
                }
            }
            if tname == "Coding" && self.try_code_coding(w, &mut objs[0]) {
                return Ok(());
            }
        }

        let src: Vec<Map<String, Value>> = objs.iter_mut().map(std::mem::take).collect();
        let is_resource = self.resolved.schema.obj.types[tidx].kind == TYPE_KIND_RESOURCE;
        let mut consumed: Vec<BTreeSet<String>> = vec![BTreeSet::new(); m];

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
            && self.cfg.use_prior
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

        let mut cohort_key: Option<String> = None;
        let mut cal_days: Option<Vec<i32>> = None;

        // Singleton key-mask MTF cache (predicts exact present-element mask in ~1 bit)
        let can_mtf = m == 1 && skip_elem.is_none() && (3..=128).contains(&elems.len());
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
                .any(|e| skip_elem != Some(e.name.as_str()) && e.is_boilerplate());
            if has_bp_def {
                let any_in = w.is_enc()
                    && elems.iter().enumerate().any(|(ei, e)| {
                        skip_elem != Some(e.name.as_str())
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
            if skip_elem == Some(elem.name.as_str()) {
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

            // Every coded cell draws on the card budget (rows x present elements is the walk's work).
            self.count(pres_is.len() as u64);
            if self.corrupt { return Ok(()); }
            self.code_elem_column(
                w,
                tname,
                elem,
                &path,
                objs,
                &pres_is,
                all_p,
                &mut ctis,
                &mut vals,
                cohort_key.as_deref(),
                &mut cal_days,
            )?;

            for ((&i, v), &ti) in pres_is.iter().zip(vals).zip(&ctis) {
                objs[i].insert(elem_jname(elem, ti), v);
            }
            if matches!(elem.name.as_str(), "code" | "medication" | "vaccineCode") {
                cohort_key = self.cal_cohort_key(objs);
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

        // Unified FHIR primitive extensions (`_<elem>` coded via schema `Extension`)
        if let Some(&ext_tidx) = self.resolved.schema.type_by_name.get("Extension") {
            let mut pexts: Vec<Vec<(String, Map<String, Value>)>> = src
                .iter()
                .enumerate()
                .map(|(i, o)| {
                    let list: Vec<(String, Map<String, Value>)> = o
                        .iter()
                        .filter(|(k, v)| k.starts_with('_') && !consumed[i].contains(*k) && v.is_object())
                        .map(|(k, v)| (k.clone(), v.as_object().cloned().unwrap()))
                        .collect();
                    for (k, _) in &list {
                        consumed[i].insert(k.clone());
                    }
                    list
                })
                .collect();
            pexts.resize(m, Vec::new());
            if w.bit(pexts.iter().any(|v| !v.is_empty()), 64000) {
                for (i, list) in pexts.iter_mut().enumerate() {
                    if m == 1 || w.bit(!list.is_empty(), 56000) {
                        let cnt = { let n_ = w.u64(&mut self.im, list.len() as u64, 0); self.count(n_) };
                        list.resize(cnt, (String::new(), Map::new()));
                        for (k, em) in list.iter_mut() {
                            self.code_text(w, k);
                            self.code_prim_ext_obj(w, em, ext_tidx)?;
                            objs[i].insert(k.clone(), Value::Object(std::mem::take(em)));
                        }
                    }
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
            .filter(|&tn| tn != "Coding" && tn != "Resource" && !(self.cfg.use_table && self.tidx.by_type.contains_key(tn)))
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
                    if let Some(days) = self.try_code_cal_col(w, vals, tname, cohort_key) {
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
                        code_int_series(w, &mut self.im, &mut ints, np, &[], &[]);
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
            let is_ds_cohort = self.cfg.use_prior
                && self.resolved.prior.calendar_grid.as_ref().is_some_and(|cg| {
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
                        self.code_column_group(w, tn, sub_tidx, &mut sub_objs, None)?;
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
            self.code_column_group(w, tn, sub_tidx, &mut slot, None)?;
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
            self.code_column_group(w, "Extension", ext_tidx, &mut col_objs[u], Some("url"))?;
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

    fn code_prim_ext_obj(
        &mut self,
        w: &mut Wire<'_, '_>,
        obj: &mut Map<String, Value>,
        ext_tidx: usize,
    ) -> Result<()> {
        let src = std::mem::take(obj);
        let mut consumed = BTreeSet::new();
        let id_in = src.get("id").and_then(Value::as_str);
        if w.bit(id_in.is_some(), 56000) {
            let mut s = id_in.unwrap_or("").to_owned();
            consumed.insert("id".to_owned());
            self.code_text(w, &mut s);
            obj.insert("id".into(), Value::String(s));
        }
        let exts_in = src
            .get("extension")
            .and_then(Value::as_array)
            .filter(|a| a.iter().all(Value::is_object))
            .map(|a| a.iter().map(|v| v.as_object().cloned().unwrap()).collect::<Vec<_>>());
        if w.bit(exts_in.is_some(), 4096) {
            consumed.insert("extension".to_owned());
            let mut arr = exts_in.unwrap_or_default();
            let n = if w.bit(arr.len() == 1, 8000) {
                1
            } else {
                { let n_ = w.u64(&mut self.im, arr.len() as u64, 1); self.count(n_) }
            };
            arr.resize(n, Map::new());
            for em in &mut arr {
                self.code_single_obj(w, em, ext_tidx)?;
            }
            obj.insert(
                "extension".into(),
                Value::Array(arr.into_iter().map(Value::Object).collect()),
            );
        }
        let extra = src
            .iter()
            .filter(|(k, _)| !consumed.contains(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect::<Map<_, _>>();
        if w.bit(!extra.is_empty(), 64000) {
            self.code_raw_members(w, obj, extra);
        }
        Ok(())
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
            let ref_idxs: Option<Vec<usize>> = if w.is_enc() {
                arr.iter()
                    .map(|it| {
                        let m = it.as_object()?;
                        if m.len() != 1 {
                            return None;
                        }
                        let r = m.get("reference")?.as_str()?;
                        self.bundle_refs.iter().position(|x| self.view_eq(x, r))
                    })
                    .collect()
            } else {
                None
            };
            if w.bit(ref_idxs.is_some(), 16000) {
                let idxs_in = ref_idxs.unwrap_or_default();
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
                *val = Value::Array(
                    out_idxs
                        .into_iter()
                        .map(|i| {
                            let mut m = Map::new();
                            m.insert(
                                "reference".into(),
                                Value::String(self.bundle_refs.get(i).cloned().unwrap_or_default()),
                            );
                            Value::Object(m)
                        })
                        .collect(),
                );
                return Ok(());
            }
        }
        let complex_arr_tidx = (n >= 3
            && tn != "Coding"
            && tn != "Reference"
            && tn != "Resource"
            && !(self.cfg.use_table && self.tidx.by_type.contains_key(tn)))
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
                    self.code_single_date(w, val);
                }
                pk if pk.is_uri_like() => {
                    let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                    self.code_uri(w, &mut s);
                    *val = Value::String(s);
                }
                _ => {
                    let mut s = match std::mem::take(val) { Value::String(s) => s, _ => String::new() };
                    if path == "Reference.reference" && !self.bundle_refs.is_empty() {
                        let rpos = if w.is_enc() {
                            self.bundle_refs.iter().position(|r| self.view_eq(r, &s))
                        } else {
                            None
                        };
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
                            *val = Value::String(self.bundle_refs.get(idx).cloned().unwrap_or_default());
                            return Ok(());
                        }
                    }
                    if path == "SampledData.data" && self.try_code_sampled_data(w, &mut s) {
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

pub(crate) fn primary_code_key(obj: &Map<String, Value>) -> String {
    let cc = obj
        .get("code")
        .or_else(|| obj.get("medicationCodeableConcept"))
        .or_else(|| obj.get("vaccineCode"));
    cc.and_then(|c| c.get("coding"))
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .map(|c0| {
            format!(
                "{}|{}",
                c0.get("system").and_then(Value::as_str).unwrap_or(""),
                c0.get("code").and_then(Value::as_str).unwrap_or("")
            )
        })
        .unwrap_or_default()
}

pub(crate) fn should_subgroup(
    schema: &CompiledSchema,
    tidx: usize,
    objs: &[Map<String, Value>],
) -> bool {
    let m = objs.len();
    if m < 4 || primary_cc_elem(schema, tidx).is_none() {
        return false;
    }
    let ks: BTreeSet<String> = objs.iter().map(primary_code_key).collect();
    ks.len() >= 2 && ks.len() * 2 <= m
}

/// Order sub-cohort keys topologically from observed same-day precedence (falls back to first-appearance on cycle).
pub(crate) fn compute_topo_korder(
    schema: &CompiledSchema,
    objs: &[Map<String, Value>],
    idxs: &[usize],
    entries: &[Value],
) -> Vec<String> {
    let mut korder: Vec<String> = Vec::new();
    let mut sub_of: Vec<usize> = Vec::with_capacity(objs.len());
    for o in objs {
        let k = primary_code_key(o);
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
