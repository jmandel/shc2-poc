//! Clean 3-Hook Pocket Card API for `shc2-fhir-engine`.
//!
//! Enables Stage 3 Domain Pocket Cards (`ips-full`, `cgm-agp`, `ecg-strip`, `insurance-card`,
//! `adi-polst`) to compose on top of the exact same zero-overfit Tier-1 engine in ~150-400 LOC each:
//! - **Hook 1 (`InvariantHook`)**: Pure FHIR-to-FHIR `JsonValue` `strip` / `hydrate` for profile-fixed
//!   invariants, deterministic narratives, and flat-tuple projections (zero custom binary formats!).
//! - **Hook 2 (`TerminologyPackHook`)**: Extra `TPK2` packs (Tier-2 published standard packs +
//!   Tier-3 ~3 KiB domain packs) and optional extra domain canonical URLs / prefixes.
//! - **Hook 3 (`ColumnPredictorHook`)**: Custom cross-column signal predictors (e.g. `EinthovenLeadHook`
//!   for 6-lead / 12-lead ECG `SampledData.data` series).

use alloc::vec::Vec;

use crate::error::Result;
use crate::json::JsonValue;
use crate::tpk2::Tpk2Pack;

/// **Hook 1:** Pure lossless FHIR-to-FHIR invariant stripper & hydrator.
///
/// Must satisfy `hydrate(strip(bundle)) == bundle` for every conformant input, and cleanly
/// leave unexpected/extra extensions & resources untouched (100% open-world fallback!).
pub trait InvariantHook {
    /// Stable identifier (for debugging/metrics).
    fn id(&self) -> &'static str;

    /// Strip profile-fixed invariants / deterministic derived fields before schema encoding.
    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue>;

    /// Deterministically hydrate stripped fields back after schema decoding.
    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue>;
}

/// **Hook 2:** Extra terminology packs (Tier-2 Standard Packs and/or Tier-3 Domain Packs)
/// and optional domain-local exact URLs / URL prefixes.
///
/// Packs returned here are stacked **ahead of** Tier-1 `tho-7.5.0.tpk` so domain codes receive
/// low 1-byte uvarint ordinals (`0..K-1`), while Tier-1 THO concepts follow seamlessly.
pub trait TerminologyPackHook {
    /// Additional `TPK2` packs in priority order (highest priority first).
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &[]
    }

    /// Optional extra exact canonical URIs (e.g. IG profile/extension URLs) stacked ahead of
    /// Tier-1's 18 universal exact roots. MUST be empty for Tier-1 `fhir-generic`!
    fn extra_exact_uris(&self) -> &[&str] {
        &[]
    }

    /// Optional extra URL prefixes (longest-first) stacked ahead of Tier-1's 15 universal prefixes.
    /// MUST be empty for Tier-1 `fhir-generic`!
    fn extra_url_prefixes(&self) -> &[&str] {
        &[]
    }
}

/// **Hook 3:** Pluggable cross-column / domain integer-series predictor (e.g. `EinthovenLeadHook`).
///
/// Built-in generic predictors occupy IDs `0..=15`; custom hooks MUST use `id() >= 16` (`16..=99`).
pub trait ColumnPredictorHook {
    /// Unique predictor ID (`16..=99`).
    fn id(&self) -> u8;

    /// Number of previously decoded series required in `prev_series` (e.g. `2` for Lead I & II).
    fn deps(&self) -> usize;

    /// Try to predict `series` from previously encoded series in the same bundle/column group.
    /// Returns `Some((sub_tag, residuals))` if the prediction is worthwhile.
    fn encode(&self, series: &[i64], prev_series: &[&[i64]]) -> Option<(u8, Vec<i64>)>;

    /// Losslessly reconstruct `series` from `(sub_tag, residuals, prev_series)`.
    fn decode(&self, sub_tag: u8, residuals: &[i64], prev_series: &[&[i64]]) -> Result<Vec<i64>>;
}

/// No-op terminology hook (used by strictly Tier-1 `fhir-generic`).
pub struct EmptyTerminologyHook;
impl TerminologyPackHook for EmptyTerminologyHook {}

/// Engine configuration for encoding & decoding.
#[derive(Clone, Copy)]
pub struct EngineConfig<'a> {
    /// Optional Hook 1 (`InvariantHook`). `None` for Tier-1 `fhir-generic`.
    pub invariant_hook: Option<&'a dyn InvariantHook>,
    /// Optional Hook 2 (`TerminologyPackHook`). `None` for Tier-1 `fhir-generic`.
    pub term_hook: Option<&'a dyn TerminologyPackHook>,
    /// Hook 3 (`ColumnPredictorHook` slice). Empty for Tier-1 `fhir-generic`.
    pub predictor_hooks: &'a [&'a dyn ColumnPredictorHook],
    /// Minimum top-level `Bundle.entry[]` template group size (default `4`).
    pub min_template_group_size: usize,
    /// Minimum nested `0..*` complex/backbone array length for columnarization (default `8`).
    pub nested_col_min_len: usize,
    /// Enable `LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M` candidate during `encode_best()` (default `true`).
    pub enable_lzma1: bool,
    /// Enable `Act6F-Rng` activity-context range coder for signal columns during `encode_best()` (default `true`).
    pub enable_act6f: bool,
    /// Optional custom preset dictionary override (defaults to Tier-1 `SpecDict-2M`).
    pub custom_dict: Option<&'a [u8]>,
}

impl<'a> Default for EngineConfig<'a> {
    fn default() -> Self {
        Self::tier1_generic()
    }
}

impl<'a> EngineConfig<'a> {
    /// Strictly Tier-1 Pure-Spec configuration (0% IG scraping, empty Tier-2/3 hooks).
    pub const fn tier1_generic() -> Self {
        Self {
            invariant_hook: None,
            term_hook: None,
            predictor_hooks: &[],
            min_template_group_size: 4,
            nested_col_min_len: 8,
            enable_lzma1: true,
            enable_act6f: true,
            custom_dict: None,
        }
    }
}
