//! Repeated residuals in an indexed layer. The shape is a property of this
//! card, so the reader needs no new Pack for a previously unseen extension.
use crate::{engine::State, range::Wire, view::canon_eq, Error, Result};
use serde_json::{Map, Value};

const MAX_DEPTH: usize = 16;
const MAX_WIDTH: usize = 256;

impl State<'_> {
    pub(crate) fn patch_columns(
        &mut self,
        w: &mut Wire<'_, '_>,
        patches: &mut [(usize, Value)],
        lim: usize,
    ) -> Result<bool> {
        let n = patches.len();
        if !(4..=4096).contains(&n) {
            return Ok(false);
        }
        let use_columns = w.is_enc()
            && patches
                .iter()
                .map(|(_, p)| p)
                .collect::<std::collections::HashSet<_>>()
                .len()
                > n / 2;
        if w.bit(use_columns, 48000) {
            let dense = w.bit(patches.iter().enumerate().all(|(i, p)| p.0 == i), 32768);
            for (i, p) in patches.iter_mut().enumerate() {
                p.0 = if dense {
                    i
                } else {
                    w.uniform(p.0 as u32, lim.max(1) as u32) as usize
                };
            }
            let mut col = patches
                .iter_mut()
                .map(|p| std::mem::take(&mut p.1))
                .collect::<Vec<_>>();
            w.trace("Bundle.entry", "patch column", |w| {
                self.patch_column(w, &mut col, 0)
            })?;
            for (p, v) in patches.iter_mut().zip(col) {
                p.1 = v;
            }
            return Ok(true);
        }
        Ok(false)
    }
    // Encode common shape once and varying leaves down the rows.
    fn patch_column(
        &mut self,
        w: &mut Wire<'_, '_>,
        vals: &mut [Value],
        depth: usize,
    ) -> Result<()> {
        let n = vals.len();
        if depth > MAX_DEPTH || self.count(n as u64) != n || n == 0 {
            return Err(Error::Format("invalid patch column".into()));
        }
        let first = &vals[0];
        let mode = if !w.is_enc() {
            0
        } else if vals.iter().all(|v| canon_eq(v, first)) {
            0
        } else if depth == MAX_DEPTH {
            4
        } else if first.as_object().is_some_and(|m| m.len() <= MAX_WIDTH)
            && vals.iter().all(|v| {
                v.as_object()
                    .is_some_and(|o| o.keys().eq(first.as_object().unwrap().keys()))
            })
        {
            1
        } else if first.as_array().is_some_and(|a| a.len() <= MAX_WIDTH)
            && vals.iter().all(|v| {
                v.as_array()
                    .is_some_and(|a| a.len() == first.as_array().unwrap().len())
            })
        {
            2
        } else if vals.iter().all(Value::is_string) {
            3
        } else {
            4
        };
        match w.uniform(mode, 5) {
            0 => {
                self.code_compact_val(w, &mut vals[0]);
                let v = vals[0].clone();
                if self.charge_copy(&v, n - 1) {
                    vals[1..].fill(v);
                }
            }
            k @ (1 | 2) => {
                let mut keys: Vec<String> = vals[0]
                    .as_object()
                    .map(|m| m.keys().cloned().collect())
                    .unwrap_or_default();
                let len = if k == 1 {
                    keys.len()
                } else {
                    vals[0].as_array().map_or(0, Vec::len)
                };
                let size = w.u64(&mut self.im, len as u64, 0);
                let len = self.count(size);
                if len > MAX_WIDTH || len.saturating_mul(n) > self.budget || depth == MAX_DEPTH {
                    return Err(Error::Format("patch column exceeds budget".into()));
                }
                keys.resize(len, String::new());
                let mut out = vec![
                    if k == 1 {
                        Value::Object(Map::new())
                    } else {
                        Value::Array(Vec::new())
                    };
                    n
                ];
                for (i, key) in keys.iter_mut().enumerate() {
                    let mut col = vals
                        .iter_mut()
                        .map(|v| {
                            if k == 1 {
                                v.get_mut(key.as_str())
                            } else {
                                v.get_mut(i)
                            }
                            .map(std::mem::take)
                            .unwrap_or_default()
                        })
                        .collect::<Vec<_>>();
                    if k == 1 {
                        self.code_text(w, key);
                    }
                    self.patch_column(w, &mut col, depth + 1)?;
                    for (row, v) in out.iter_mut().zip(col) {
                        if k == 1 {
                            if row
                                .as_object_mut()
                                .unwrap()
                                .insert(key.clone(), v)
                                .is_some()
                            {
                                return Err(Error::Format("duplicate column name".into()));
                            }
                        } else {
                            row.as_array_mut().unwrap().push(v);
                        }
                    }
                }
                for (v, r) in vals.iter_mut().zip(out) {
                    *v = r;
                }
            }
            3 => {
                if self.try_code_cal_col(w, vals, "", None).is_none()
                    && !self.try_code_seq_str_col(w, vals)
                {
                    for v in vals {
                        let mut s = std::mem::take(v).as_str().unwrap_or_default().to_owned();
                        self.code_text(w, &mut s);
                        *v = Value::String(s);
                    }
                }
            }
            _ => {
                for v in vals {
                    self.code_raw(w, v);
                }
            }
        }
        Ok(())
    }
}
