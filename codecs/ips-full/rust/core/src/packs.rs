//! Hook 2 (`IpsTerminologyHook`): Tier-2 Published Standard `TPK2` Packs + IPS-Absent Local Pack.
//!
//! Embeds and lazily decompresses the three modular Tier-2 `TPK2` `.br` packs from
//! `crates/shc2-fhir-engine/assets/packs/` using exact-capacity allocation (zero `Vec` doubling
//! spikes inside the 64 MiB WASM linear memory ceiling):
//!   1. `ips-absent` local `TPK2` pack (15 HL7 IPS absent-unknown concepts, ordinals `0..14`, 1-byte uvarint)
//!   2. `pack-open-clinical.tpk.br` (208,918 concepts: CVX, UCUM, LOINC, ICD-10-CM, HCPCS, MDC)
//!   3. `pack-drug-standards.tpk.br` (133,019 concepts: EDQM, WHO ATC, RxNorm)
//!   4. `pack-snomed-full.tpk.br` (395,171 concepts: SNOMED CT with dual PT + HL7-FSN displays)
//! Stacked ahead of Tier-1 `tho-7.5.0.tpk` (62,508 concepts / 1,254 HL7 THO systems).

use alloc::vec;
use alloc::vec::Vec;
use core::cell::RefCell;

use brotli::{
    Allocator, BrotliDecompressStream, BrotliResult, BrotliState, SliceWrapper, SliceWrapperMut,
};
use shc2_fhir_engine::tpk2::{TPK2_DISP_PT_ONLY, TPK2_FORMAT_VERSION, TPK2_MAGIC};
use shc2_fhir_engine::{EngineError, Result, TerminologyPackHook, Tier1Assets, Tpk2Pack};

static PACK_OPEN_CLINICAL_BR: &[u8] =
    include_bytes!("../../../../../crates/shc2-fhir-engine/assets/packs/pack-open-clinical.tpk.br");
static PACK_DRUG_STANDARDS_BR: &[u8] =
    include_bytes!("../../../../../crates/shc2-fhir-engine/assets/packs/pack-drug-standards.tpk.br");
static PACK_SNOMED_FULL_BR: &[u8] =
    include_bytes!("../../../../../crates/shc2-fhir-engine/assets/packs/pack-snomed-full.tpk.br");

/// Exact uncompressed sizes of the three embedded Tier-2 TPK2 packs (for zero-doubling `try_reserve_exact`).
const OPEN_CLINICAL_RAW_LEN: usize = 14_313_684;
const DRUG_STANDARDS_RAW_LEN: usize = 6_067_132;
const SNOMED_FULL_RAW_LEN: usize = 16_823_907;

/// Official HL7 IPS 2.0.1 `absent-unknown-uv-ips` CodeSystem (15 concepts, sorted by UTF-8 code).
pub const IPS_ABSENT_SYSTEM: &str = "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips";

const IPS_ABSENT_CONCEPTS: &[(&str, &str)] = &[
    ("no-allergy-info", "No information about allergies"),
    ("no-device-info", "No information about device"),
    ("no-immunization-info", "No information about immunizations"),
    ("no-known-allergies", "No known allergies"),
    ("no-known-devices", "No known devices in use"),
    (
        "no-known-environmental-allergies",
        "No known environmental allergies",
    ),
    ("no-known-food-allergies", "No known food allergies"),
    ("no-known-immunizations", "No known immunizations"),
    (
        "no-known-medication-allergies",
        "No known medication allergies",
    ),
    ("no-known-medications", "No known medications"),
    ("no-known-problems", "No known problems"),
    ("no-known-procedures", "No known procedures"),
    ("no-medication-info", "No information about medications"),
    (
        "no-problem-info",
        "No information about current problems",
    ),
    (
        "no-procedure-info",
        "No information about past history of procedures",
    ),
];

/// Published HL7 IPS / EU EPS / SHC2 IPS exact canonical URIs stacked ahead of Tier-1 universal URIs.
pub const IPS_EXTRA_EXACT_URIS: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle",
    "http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips",
    "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
    "http://standardterms.edqm.eu",
    "http://www.whocc.no/atc",
    "http://hl7.org/fhir/sid/cvx",
    "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
    "urn:ietf:rfc:3986",
    "urn:ietf:rfc:9562",
    "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
];

/// Published HL7 IPS / EU EPS / SHC2 IPS URL prefixes (longest-first).
pub const IPS_EXTRA_URL_PREFIXES: &[&str] = &[
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-",
    "http://hl7.org/fhir/uv/ips/StructureDefinition/",
    "http://hl7.eu/fhir/eps/StructureDefinition/",
    "http://hl7.eu/fhir/base/StructureDefinition/",
    "http://hl7.org/fhir/StructureDefinition/",
];

// ---------------------------------------------------------------------------
// Zero-reallocation exact-capacity Brotli decompressor
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Default)]
struct VecAlloc;

struct VecMem<T>(Vec<T>);

impl<T> Default for VecMem<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> SliceWrapper<T> for VecMem<T> {
    fn slice(&self) -> &[T] {
        &self.0
    }
}

impl<T> SliceWrapperMut<T> for VecMem<T> {
    fn slice_mut(&mut self) -> &mut [T] {
        &mut self.0
    }
}

impl<T: Default + Clone> Allocator<T> for VecAlloc {
    type AllocatedMemory = VecMem<T>;

    fn alloc_cell(&mut self, len: usize) -> VecMem<T> {
        let mut v = Vec::new();
        if v.try_reserve_exact(len).is_ok() {
            v.resize(len, T::default());
        }
        VecMem(v)
    }

    fn free_cell(&mut self, mut data: VecMem<T>) {
        data.0.clear();
        data.0.shrink_to_fit();
    }
}

fn decompress_exact_br(src: &[u8], expected_len: usize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    out.try_reserve_exact(expected_len)
        .map_err(|_| EngineError::Limit("out of memory reserving tier-2 pack"))?;

    let mut state = BrotliState::new(VecAlloc, VecAlloc, VecAlloc);
    let mut available_in = src.len();
    let mut input_offset = 0usize;
    let mut chunk = vec![0u8; 16_384];
    let mut total_out = 0usize;
    let max_out = expected_len.saturating_add(65_536);

    loop {
        let mut available_out = chunk.len();
        let mut output_offset = 0usize;
        let res = BrotliDecompressStream(
            &mut available_in,
            &mut input_offset,
            src,
            &mut available_out,
            &mut output_offset,
            &mut chunk,
            &mut total_out,
            &mut state,
        );
        if output_offset > 0 {
            let new_len = out
                .len()
                .checked_add(output_offset)
                .ok_or(EngineError::Limit("pack size overflow"))?;
            if new_len > max_out {
                return Err(EngineError::Limit("tier-2 pack exceeded expected size"));
            }
            if new_len > out.capacity() {
                out.try_reserve(output_offset)
                    .map_err(|_| EngineError::Limit("out of memory growing tier-2 pack"))?;
            }
            out.extend_from_slice(&chunk[..output_offset]);
        }
        match res {
            BrotliResult::ResultSuccess => {
                if available_in != 0 {
                    return Err(EngineError::Malformed("trailing bytes in tier-2 pack"));
                }
                return Ok(out);
            }
            BrotliResult::NeedsMoreOutput => continue,
            BrotliResult::NeedsMoreInput => {
                return Err(EngineError::Malformed("truncated tier-2 pack"));
            }
            BrotliResult::ResultFailure => {
                return Err(EngineError::Malformed("corrupt tier-2 pack"));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Pure-Rust tiny `TPK2` v2 builder for the 15-concept IPS-Absent local pack
// ---------------------------------------------------------------------------

fn push_uvar(buf: &mut Vec<u8>, mut v: usize) {
    while v >= 0x80 {
        buf.push(((v & 0x7f) as u8) | 0x80);
        v >>= 7;
    }
    buf.push(v as u8);
}

fn push_len_str(buf: &mut Vec<u8>, s: &str) {
    push_uvar(buf, s.len());
    buf.extend_from_slice(s.as_bytes());
}

fn build_ips_local_tpk2() -> Result<Tpk2Pack> {
    let concept_count = IPS_ABSENT_CONCEPTS.len() as u32;
    let block_size: u16 = 128;

    // Build single front-coded block (all 15 concepts fit in 1 block)
    let mut block_data = Vec::with_capacity(1024);
    let mut prev: &[u8] = &[];
    for &(code, _) in IPS_ABSENT_CONCEPTS {
        let cb = code.as_bytes();
        let mut shared = 0usize;
        let max_s = prev.len().min(cb.len()).min(255);
        while shared < max_s && prev[shared] == cb[shared] {
            shared += 1;
        }
        block_data.push(shared as u8);
        let suf = &cb[shared..];
        push_uvar(&mut block_data, suf.len());
        block_data.extend_from_slice(suf);
        prev = cb;
    }
    for &(_, disp) in IPS_ABSENT_CONCEPTS {
        block_data.push(TPK2_DISP_PT_ONLY);
        push_len_str(&mut block_data, disp);
    }

    let mut out = Vec::with_capacity(1536);
    // 24-byte header (offsets patched below)
    out.extend_from_slice(TPK2_MAGIC);
    out.push(TPK2_FORMAT_VERSION);
    out.push(0); // flags
    out.extend_from_slice(&block_size.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes()); // system_count = 1
    out.extend_from_slice(&concept_count.to_le_bytes()); // total_concepts = 15
    out.extend_from_slice(&0u32.to_le_bytes()); // systems_dir_off placeholder
    out.extend_from_slice(&0u32.to_le_bytes()); // uri_order_off placeholder

    push_len_str(&mut out, "ips-absent-local");
    push_len_str(&mut out, "2.0.1");

    // Align to 4 bytes
    while (out.len() & 3) != 0 {
        out.push(0);
    }

    let uri_off = out.len() as u32;
    let uri_len = IPS_ABSENT_SYSTEM.len() as u16;
    out.extend_from_slice(IPS_ABSENT_SYSTEM.as_bytes());
    while (out.len() & 3) != 0 {
        out.push(0);
    }

    let block_offsets_off = out.len() as u32;
    out.extend_from_slice(&0u32.to_le_bytes()); // block 0 starts at rel offset 0

    let block_data_off = out.len() as u32;
    out.extend_from_slice(&block_data);
    while (out.len() & 3) != 0 {
        out.push(0);
    }

    let systems_dir_off = out.len() as u32;
    out.extend_from_slice(&uri_off.to_le_bytes());
    out.extend_from_slice(&uri_len.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // pad
    out.extend_from_slice(&0u32.to_le_bytes()); // base_ordinal = 0
    out.extend_from_slice(&concept_count.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes()); // block_count = 1
    out.extend_from_slice(&block_offsets_off.to_le_bytes());
    out.extend_from_slice(&block_data_off.to_le_bytes());

    let uri_order_off = out.len() as u32;
    out.extend_from_slice(&0u32.to_le_bytes()); // sid 0

    // Patch header offsets
    out[16..20].copy_from_slice(&systems_dir_off.to_le_bytes());
    out[20..24].copy_from_slice(&uri_order_off.to_le_bytes());

    Tpk2Pack::from_bytes(out)
}

// ---------------------------------------------------------------------------
// Decompressed Tier-2 + Local Pack Bundle & Lazy Cache
// ---------------------------------------------------------------------------

pub struct IpsPacks {
    pub ips_local: Tpk2Pack,
    pub open_clinical: Tpk2Pack,
    pub drug_standards: Tpk2Pack,
    pub snomed_full: Tpk2Pack,
}

impl IpsPacks {
    pub fn load() -> Result<Self> {
        let ips_local = build_ips_local_tpk2()?;
        // Allocate largest pack first to avoid heap fragmentation inside 64 MiB linear memory.
        let snomed_raw = decompress_exact_br(PACK_SNOMED_FULL_BR, SNOMED_FULL_RAW_LEN)?;
        let snomed_full = Tpk2Pack::from_bytes(snomed_raw)?;
        let open_raw = decompress_exact_br(PACK_OPEN_CLINICAL_BR, OPEN_CLINICAL_RAW_LEN)?;
        let open_clinical = Tpk2Pack::from_bytes(open_raw)?;
        let drug_raw = decompress_exact_br(PACK_DRUG_STANDARDS_BR, DRUG_STANDARDS_RAW_LEN)?;
        let drug_standards = Tpk2Pack::from_bytes(drug_raw)?;
        Ok(Self {
            ips_local,
            open_clinical,
            drug_standards,
            snomed_full,
        })
    }

    pub fn hook(&self) -> IpsTerminologyHook<'_> {
        IpsTerminologyHook {
            packs: [
                &self.ips_local,
                &self.open_clinical,
                &self.drug_standards,
                &self.snomed_full,
            ],
        }
    }
}

pub struct IpsTerminologyHook<'a> {
    packs: [&'a Tpk2Pack; 4],
}

impl<'a> TerminologyPackHook for IpsTerminologyHook<'a> {
    fn extra_packs(&self) -> &[&Tpk2Pack] {
        &self.packs
    }

    fn extra_exact_uris(&self) -> &[&str] {
        IPS_EXTRA_EXACT_URIS
    }

    fn extra_url_prefixes(&self) -> &[&str] {
        IPS_EXTRA_URL_PREFIXES
    }
}

/// Combined Tier-1 + Tier-2 lazy asset cache for `ips-full`.
///
/// - On `shc_decode`, Tier-2 packs stay cached in `packs` for fast repeated decodes (~51 MiB peak).
/// - On `shc_encode`, `packs` is dropped between Phase 1 (schema encoding) and Phase 2
///   (Brotli-11 `-w 21` + LZMA1 `lc=0`) so the 16 MiB Brotli H10 forest reuses freed space and
///   peak WASM RAM stays well below 64 MiB (1024 pages).
pub struct IpsAssets {
    pub tier1: Tier1Assets,
    packs: RefCell<Option<IpsPacks>>,
}

impl Default for IpsAssets {
    fn default() -> Self {
        Self::new()
    }
}

impl IpsAssets {
    pub const fn new() -> Self {
        Self {
            tier1: Tier1Assets::new(),
            packs: RefCell::new(None),
        }
    }

    /// Ensure Tier-2 packs are loaded, run `f`, and keep them cached (used by `shc_decode`).
    pub fn with_packs_cached<T, F: FnOnce(&IpsPacks) -> Result<T>>(&self, f: F) -> Result<T> {
        {
            let mut slot = self.packs.borrow_mut();
            if slot.is_none() {
                *slot = Some(IpsPacks::load()?);
            }
        }
        let guard = self.packs.borrow();
        let packs = guard
            .as_ref()
            .ok_or(EngineError::Malformed("tier-2 packs unavailable"))?;
        f(packs)
    }

    /// Ensure Tier-2 packs are loaded, run `f`, then release them to reclaim ~35.5 MiB before
    /// Brotli-11 / LZMA1 entropy compression in `shc_encode`.
    pub fn with_packs_transient<T, F: FnOnce(&IpsPacks) -> Result<T>>(&self, f: F) -> Result<T> {
        let res = self.with_packs_cached(f);
        // Release ~35.5 MiB Tier-2 packs so linear WASM heap rewinds cleanly before Brotli-11!
        let _ = self.packs.borrow_mut().take();
        res
    }
}
