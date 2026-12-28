//! The keys of a profile, the values that they allow, and the rules for a value
//! that a file leaves out (sections 3.2 and 3.3 of SPEC.md).

use crate::blocks::{AREA_LEN, get16};
use crate::error::Origin;

/// Longest name of a profile.
pub(crate) const NAME: usize = 16;

/* ---- the keys: each one is known by its position in KEYS ---- */

pub(crate) const SPEED: usize = 0;
pub(crate) const CL: usize = 1;
pub(crate) const TRAS: usize = 4;
pub(crate) const VDD: usize = 5;
pub(crate) const VDDQ: usize = 6;
pub(crate) const VPP: usize = 7;
pub(crate) const VMC: usize = 8;
pub(crate) const TCK: usize = 9;
pub(crate) const TAA: usize = 10;
pub(crate) const TRP_PS: usize = 12;
pub(crate) const TRAS_PS: usize = 13;
pub(crate) const TRC: usize = 14;
pub(crate) const TWR: usize = 15;
pub(crate) const FINE_1: usize = 19;
pub(crate) const TFAW: usize = 23;
pub(crate) const FINE: usize = 27;
pub(crate) const RATE: usize = 28;
pub(crate) const BOOST: usize = 29;
pub(crate) const SKIP: usize = 30;
pub(crate) const KEYS: [&str; 31] = [
    "speed", "cl", "trcd", "trp", "tras", "vdd_mv", "vddq_mv", "vpp_mv", "vmc_mv", "tck_ps", "taa_ps", "trcd_ps", "trp_ps",
    "tras_ps", "trc_ps", "twr_ps", "trfc1_ns", "trfc2_ns", "trfcsb_ns", "trrd_l_ps", "tccd_l_ps", "tccd_l_wr_ps", "tccd_l_wr2_ps",
    "tfaw_ps", "tccd_l_wtr_ps", "tccd_s_wtr_ps", "trtp_ps", "fine", "command_rate", "boost", "skip",
];
/// Keys that must be there, in each format that is written.
pub(crate) const REQUIRED: core::ops::RangeInclusive<usize> = SPEED..=VDD;
pub(crate) const fn xmp_only(k: usize) -> bool {
    matches!(k, VMC | RATE | BOOST)
}
pub(crate) fn allowed(k: usize, v: u32) -> bool {
    match k {
        SPEED => (3200..=12800).contains(&v),
        CL => latency(v),
        2..=TRAS => (1..=999).contains(&v),
        VDD | VDDQ | VMC => (1000..=1500).contains(&v) && v % 50 == 0,
        VPP => (1500..=2100).contains(&v) && v % 50 == 0,
        FINE | SKIP => v <= 1,
        RATE => v <= 3,
        BOOST => v <= 255,
        _ => (1..=65535).contains(&v),
    }
}
pub(crate) const fn latency(c: u32) -> bool {
    c >= 20 && c <= 98 && c % 2 == 0
}
/// The eight finer timings in XMP's order, counted from the first one in KEYS.
pub(crate) const XMP_FINE: [usize; 8] = [0, 2, 3, 5, 6, 1, 7, 4];

/* ---- a file in memory, and the rules for a value that it leaves out ---- */

/// Which table: `[[profile]]` for both formats, `[profile.xmp]` or `[profile.expo]`.
pub(crate) const BOTH: usize = 0;
pub(crate) const INTEL: usize = 1;
pub(crate) const AMD: usize = 2;

/// Values of one table. Bit k of `set` says that the file has key k.
#[derive(Clone, Copy, Default)]
pub(crate) struct Table {
    pub(crate) seen: bool,
    pub(crate) set: u32,
    pub(crate) v: [u16; KEYS.len()],
    /// Bit i stands for a CAS latency of 20 + 2 i. 0 if there is no list.
    pub(crate) cl_list: u64,
}
impl Table {
    pub(crate) fn get(&self, k: usize) -> Option<u16> {
        if self.set >> k & 1 == 1 { self.v.get(k).copied() } else { None }
    }
    pub(crate) fn put(&mut self, k: usize, v: u16) {
        self.set |= 1 << k;
        if let Some(x) = self.v.get_mut(k) {
            *x = v;
        }
    }
}
#[derive(Clone, Copy, Default)]
pub(crate) struct Profile {
    /// Where it begins in the file, for messages.
    pub(crate) line: u32,
    pub(crate) name: Option<([u8; NAME], usize)>,
    pub(crate) t: [Table; 3],
}
/// Everything that a file says.
pub(crate) struct File {
    pub(crate) count: usize,
    pub(crate) p: [Profile; 2],
    /// Bit 0 for XMP, bit 1 for EXPO.
    pub(crate) formats: u8,
    pub(crate) pmic: Option<[u8; 2]>,
    pub(crate) pad: Option<u8>,
    pub(crate) revision: Option<u8>,
    pub(crate) unknown: [Option<u8>; AREA_LEN],
}
impl File {
    pub(crate) const fn new() -> Self {
        const T: Table = Table { seen: false, set: 0, v: [0; KEYS.len()], cl_list: 0 };
        const P: Profile = Profile { line: 0, name: None, t: [T; 3] };
        Self { count: 0, p: [P; 2], formats: 3, pmic: None, pad: None, revision: None, unknown: [None; AREA_LEN] }
    }
    /// Section 3.3: does the file write this profile, 0 or 1, in this format?
    pub(crate) fn writes(&self, f: usize, n: usize) -> bool {
        self.formats >> (f - 1) & 1 == 1 && self.p.iter().take(self.count).nth(n).is_some_and(|p| !p.skipped(f))
    }
}

impl Profile {
    /// Section 3.3: the format's own table, then the shared one.
    pub(crate) fn get(&self, f: usize, k: usize) -> Option<u16> {
        self.t.get(f)?.get(k).or_else(|| self.t[BOTH].get(k))
    }
    /// Section 3.2: a value and where it comes from. `None` if it is missing
    /// or doesn't fit into 16 bits.
    pub(crate) fn value(&self, f: usize, k: usize, card: &[u8]) -> Option<(u16, Origin)> {
        if let Some(v) = self.get(f, k) {
            return Some((v, Origin::File));
        }
        let of = |k| self.value(f, k, card).map(|x| u32::from(x.0));
        let speed = of_speed(self, f)?;
        let (v, from) = match k {
            VDDQ => (of(VDD)?, Origin::File),
            VPP => (1800, Origin::Rule),
            VMC => (1100, Origin::Rule),
            RATE => (2, Origin::Rule),
            BOOST => (0, Origin::Empty),
            FINE => (u32::from(f == AMD), Origin::Rule),
            TCK => (2_000_000 / speed, Origin::File),
            TAA..=TRAS_PS => (u32::from(self.get(f, k - TAA + CL)?) * of(TCK)?, Origin::File),
            TRC => (of(TRAS_PS)? + of(TRP_PS)?, Origin::File),
            TWR..=18 => (get16(card, 40 + 2 * (k - TWR)).into(), Origin::Card),
            TFAW => (u32::from(*card.get(84)?) * 2_000_000 / speed, Origin::Rule),
            FINE_1..=26 => (get16(card, 70 + 3 * (k - FINE_1)).into(), Origin::Card),
            _ => return None,
        };
        u16::try_from(v).ok().map(|v| (v, from))
    }
    pub(crate) fn skipped(&self, f: usize) -> bool {
        self.t.get(f).is_some_and(|t| t.get(SKIP) == Some(1))
    }
    /// `cl_list` as bits, or only `cl` if there is no list (section 4.2).
    pub(crate) fn latencies(&self) -> u64 {
        match (self.t[INTEL].cl_list, self.t[BOTH].cl_list) {
            (0, 0) => self.get(INTEL, CL).map_or(0, |c| 1 << (c.saturating_sub(20) / 2).min(39)),
            (0, m) | (m, _) => m,
        }
    }
}
fn of_speed(p: &Profile, f: usize) -> Option<u32> {
    p.get(f, SPEED).map(|s| u32::from(s.max(1)))
}
