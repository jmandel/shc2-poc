//! Encoder-only accounting. Nothing here feeds the probability models.
//! Charge each symbol to the innermost active scope. Batch products to
//! avoid taking a logarithm per bit. Slots carry their schema path into pass 2.
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Cost {
    pub path: String,
    pub kind: &'static str,
    pub bits: f64,
}

#[derive(Clone, Debug)]
pub(crate) struct Ledger {
    path: String,
    kind: &'static str,
    product: f64,
    totals: BTreeMap<(String, &'static str), f64>,
    pub slots: Vec<String>,
}

impl Ledger {
    pub fn new() -> Self {
        Self {
            path: "Bundle".to_owned(),
            kind: "structure",
            product: 1.0,
            totals: BTreeMap::new(),
            slots: vec![],
        }
    }
    #[inline]
    pub fn charge(&mut self, p: f64) {
        self.product *= p;
        if self.product < 1e-260 {
            self.flush();
        }
    }
    fn flush(&mut self) {
        if self.product == 1.0 {
            return;
        }
        *self
            .totals
            .entry((self.path.clone(), self.kind))
            .or_default() -= self.product.log2();
        self.product = 1.0;
    }
    pub fn remember(&mut self) {
        self.slots.push(self.path.clone());
    }
    pub fn enter(&mut self, path: &str, kind: &'static str) -> (Option<String>, &'static str) {
        self.flush();
        let old = (!path.is_empty()).then(|| std::mem::replace(&mut self.path, path.into()));
        (old, std::mem::replace(&mut self.kind, kind))
    }
    pub fn leave(&mut self, (path, kind): (Option<String>, &'static str)) {
        self.flush();
        if let Some(old) = path {
            self.path = old;
        }
        self.kind = kind;
    }
    pub fn finish(mut self, bytes: usize) -> Vec<Cost> {
        self.flush();
        let mut costs: Vec<_> = self
            .totals
            .into_iter()
            .map(|((path, kind), bits)| Cost { path, kind, bits })
            .collect();
        costs.sort_by(|a, b| b.bits.total_cmp(&a.bits));
        let bits = (8 * bytes) as f64 - costs.iter().map(|c| c.bits).sum::<f64>();
        costs.push(Cost {
            path: "SH2".into(),
            kind: "framing and rounding",
            bits,
        });
        costs
    }
}
