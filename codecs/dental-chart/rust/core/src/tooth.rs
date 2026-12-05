//! 32-tooth permanent adult dentition metadata (Universal 1..32, ISO 3950 FDI, SNOMED CT)
//! and anatomically continuous 2D periodontal arch walks.

pub struct ToothMeta {
    pub universal: u8,
    pub fdi: u8,
    pub sctid: u32,
    pub is_wisdom: bool,
    pub is_multi_rooted: bool,
}

pub const TEETH: [ToothMeta; 32] = [
    // Q1: Maxillary Right (Universal 1..8, FDI 18..11)
    ToothMeta { universal: 1,  fdi: 18, sctid: 68085002,  is_wisdom: true,  is_multi_rooted: true },
    ToothMeta { universal: 2,  fdi: 17, sctid: 863902006, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 3,  fdi: 16, sctid: 865995000, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 4,  fdi: 15, sctid: 36492000,  is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 5,  fdi: 14, sctid: 57826002,  is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 6,  fdi: 13, sctid: 860767006, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 7,  fdi: 12, sctid: 424877001, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 8,  fdi: 11, sctid: 422653006, is_wisdom: false, is_multi_rooted: false },
    // Q2: Maxillary Left (Universal 9..16, FDI 21..28)
    ToothMeta { universal: 9,  fdi: 21, sctid: 424399000, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 10, fdi: 22, sctid: 423185002, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 11, fdi: 23, sctid: 860780009, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 12, fdi: 24, sctid: 61897005,  is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 13, fdi: 25, sctid: 23226009,  is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 14, fdi: 26, sctid: 865988009, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 15, fdi: 27, sctid: 863901004, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 16, fdi: 28, sctid: 87704003,  is_wisdom: true,  is_multi_rooted: true },
    // Q3: Mandibular Left (Universal 17..24, FDI 38..31)
    ToothMeta { universal: 17, fdi: 38, sctid: 74344005,  is_wisdom: true,  is_multi_rooted: true },
    ToothMeta { universal: 18, fdi: 37, sctid: 863898000, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 19, fdi: 36, sctid: 866006002, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 20, fdi: 35, sctid: 24573005,  is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 21, fdi: 34, sctid: 2400006,   is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 22, fdi: 33, sctid: 860782001, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 23, fdi: 32, sctid: 423331005, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 24, fdi: 31, sctid: 425106001, is_wisdom: false, is_multi_rooted: false },
    // Q4: Mandibular Right (Universal 25..32, FDI 41..48)
    ToothMeta { universal: 25, fdi: 41, sctid: 424575004, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 26, fdi: 42, sctid: 423937004, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 27, fdi: 43, sctid: 860785004, is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 28, fdi: 44, sctid: 80140008,  is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 29, fdi: 45, sctid: 8873007,   is_wisdom: false, is_multi_rooted: false },
    ToothMeta { universal: 30, fdi: 46, sctid: 866005003, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 31, fdi: 47, sctid: 863899008, is_wisdom: false, is_multi_rooted: true },
    ToothMeta { universal: 32, fdi: 48, sctid: 38994002,  is_wisdom: true,  is_multi_rooted: true },
];

pub const TOOTH_KINDS: [&[u8]; 8] = [
    b"central incisor",
    b"lateral incisor",
    b"canine",
    b"first premolar",
    b"second premolar",
    b"first molar",
    b"second molar",
    b"third molar",
];

/// Site indices inside [MB, B, DB, ML, L, DL]:
/// 0 = MB, 1 = B, 2 = DB, 3 = ML, 4 = L, 5 = DL.
#[derive(Clone, Copy)]
pub struct WalkStep {
    /// 0-based tooth index (0..31 for Universal 1..32).
    pub tooth_idx: u8,
    /// Site index (0..5 for MB, B, DB, ML, L, DL).
    pub site_idx: u8,
    /// True if site is mid-buccal (B) or mid-lingual (L); false if interproximal (MB/DB/ML/DL).
    pub is_mid: bool,
    /// True if this step begins a new dental arch (maxillary or mandibular).
    pub arch_start: bool,
}

/// Builds the 192-site anatomically contiguous 2D arch walk:
/// 1. Maxillary Buccal:  teeth 1..=16 (Q1: DB->B->MB, Q2: MB->B->DB)
/// 2. Maxillary Lingual: teeth 16..=1 (Q2: DL->L->ML, Q1: ML->L->DL)
/// 3. Mandibular Buccal: teeth 17..=32 (Q3: DB->B->MB, Q4: MB->B->DB)
/// 4. Mandibular Lingual: teeth 32..=17 (Q4: DL->L->ML, Q3: ML->L->DL)
pub const ARCH_WALK: [WalkStep; 192] = {
    let mut w = [WalkStep { tooth_idx: 0, site_idx: 0, is_mid: false, arch_start: false }; 192];
    let mut k = 0usize;

    // 1. Maxillary Buccal: tooth_idx 0..16
    let mut t = 0usize;
    while t < 16 {
        let sites: [u8; 3] = if t < 8 { [2, 1, 0] } else { [0, 1, 2] }; // Q1: DB,B,MB; Q2: MB,B,DB
        let mut s = 0usize;
        while s < 3 {
            let si = sites[s];
            w[k] = WalkStep {
                tooth_idx: t as u8,
                site_idx: si,
                is_mid: si == 1,
                arch_start: k == 0,
            };
            k += 1;
            s += 1;
        }
        t += 1;
    }

    // 2. Maxillary Lingual: tooth_idx 15..=0
    let mut t = 16usize;
    while t > 0 {
        t -= 1;
        let sites: [u8; 3] = if t >= 8 { [5, 4, 3] } else { [3, 4, 5] }; // Q2: DL,L,ML; Q1: ML,L,DL
        let mut s = 0usize;
        while s < 3 {
            let si = sites[s];
            w[k] = WalkStep {
                tooth_idx: t as u8,
                site_idx: si,
                is_mid: si == 4,
                arch_start: false,
            };
            k += 1;
            s += 1;
        }
    }

    // 3. Mandibular Buccal: tooth_idx 16..32
    let mut t = 16usize;
    while t < 32 {
        let sites: [u8; 3] = if t < 24 { [2, 1, 0] } else { [0, 1, 2] }; // Q3: DB,B,MB; Q4: MB,B,DB
        let mut s = 0usize;
        while s < 3 {
            let si = sites[s];
            w[k] = WalkStep {
                tooth_idx: t as u8,
                site_idx: si,
                is_mid: si == 1,
                arch_start: t == 16 && s == 0,
            };
            k += 1;
            s += 1;
        }
        t += 1;
    }

    // 4. Mandibular Lingual: tooth_idx 31..=16
    let mut t = 32usize;
    while t > 16 {
        t -= 1;
        let sites: [u8; 3] = if t >= 24 { [5, 4, 3] } else { [3, 4, 5] }; // Q4: DL,L,ML; Q3: ML,L,DL
        let mut s = 0usize;
        while s < 3 {
            let si = sites[s];
            w[k] = WalkStep {
                tooth_idx: t as u8,
                site_idx: si,
                is_mid: si == 4,
                arch_start: false,
            };
            k += 1;
            s += 1;
        }
    }

    w
};
