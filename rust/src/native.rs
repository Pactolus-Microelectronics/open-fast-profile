//! The OFP profile on the card: 32 bytes that a person and a tool can understand
//! without a secret document. The rules are in the `CARD.md` of the repository.
//!
//! No motherboard reads these bytes. A computer still starts with the XMP or EXPO
//! profile next to them. They say in plain numbers what these two store in
//! picoseconds, who made the profile and where its numbers come from, and they
//! hold a seal over all XMP and EXPO bytes.

use crate::blocks::{AREA, AREA_LEN, base_ok, check, crc16, get16, has_user_profile_behind};

/// Where the 32 bytes begin.
pub const AT: usize = 960;
/// How many bytes they are.
pub const LEN: usize = 32;
/// Letters that `by` has room for.
pub const BY: usize = 11;

/// Where the numbers of a profile come from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Source {
    /// Nobody said it.
    #[default]
    NotStated = 0,
    /// Printed on the box or the stick.
    Label = 1,
    /// A public report of the maker.
    Report = 2,
    /// Read from another card.
    Card = 3,
    /// Somebody has tested them.
    Measured = 4,
}

/// The content of the 32 bytes, without the seal and the checksum.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Native {
    /// It describes profile 2 of XMP and EXPO, and not profile 1.
    pub second: bool,
    /// Where the numbers come from.
    pub source: Source,
    /// Data rate in MT/s.
    pub speed: u16,
    /// CL, tRCD, tRP and tRAS in ticks.
    pub ticks: [u8; 4],
    /// Memory voltage in mV.
    pub vdd_mv: u16,
    /// Output voltage in mV.
    pub vddq_mv: u16,
    /// Year without the century, month and day. All 0: nobody said it.
    pub date: [u8; 3],
    /// Who made it: printable ASCII, filled up with spaces.
    pub by: [u8; BY],
}

/// What stands in the 32 bytes of a card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum State {
    /// Only zeros.
    Empty = 0,
    /// Something else: an XMP user profile, or data of the maker.
    Taken = 1,
    /// An OFP profile with a wrong checksum, or with a value that isn't allowed.
    Damaged = 2,
    /// The profile is healthy, but the XMP or EXPO bytes are no longer the ones that it was made for.
    Changed = 3,
    /// The seal fits, but XMP or EXPO says something else than the profile.
    Contradicts = 4,
    /// Everything fits.
    Right = 5,
}

/// Why [`put`] refuses. The card is then as it was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Refusal {
    /// Not 1,024 bytes, not DDR5, or one of the five checksums is wrong.
    Card = 1,
    /// The 32 bytes hold something else, or an XMP user profile uses their place.
    Taken = 2,
    /// A value that isn't allowed.
    Value = 3,
    /// XMP or EXPO says something else, or the card has no such profile.
    Contradicts = 4,
    /// By chance, the bytes would also be an XMP user profile. Another date or name helps.
    Chance = 5,
}

const fn bcd(v: u8) -> u8 {
    v / 10 * 16 + v % 10
}
const fn from_bcd(v: u8) -> Option<u8> {
    if v >> 4 < 10 && v & 15 < 10 { Some((v >> 4) * 10 + (v & 15)) } else { None }
}
/// CRC-32 as in ZIP and PNG. It has nothing in common with the CRC of XMP and EXPO, so a
/// block that somebody changed and gave a new checksum still breaks the seal.
fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0, |c, &b| (0..8).fold(c ^ u32::from(b), |c, _| c >> 1 ^ (0xEDB8_8320 & (c & 1).wrapping_neg())))
}
/// The checksum of the 32 bytes: the CRC of XMP, and then its two bytes XOR the letters `O` and `F`.
/// Without the letters, one profile in 256 would also be an XMP user profile, because this CRC
/// often ends at 0 behind its own checksum. With them it never does, if zeros stand behind.
fn own_sum(b: &[u8]) -> u16 {
    crc16(b.get(..LEN - 2).unwrap_or(&[])) ^ u16::from_le_bytes(*b"OF")
}
fn area(card: &[u8]) -> &[u8] {
    card.get(AREA..AREA + AREA_LEN).unwrap_or(&[])
}
/// Two of the three letters are enough, so that one broken letter is damage and not somebody else's data.
fn letters(b: &[u8]) -> bool {
    b.iter().zip(b"OFP").filter(|(a, b)| a == b).count() >= 2
}

impl Native {
    fn allowed(&self) -> bool {
        let volt = |v: u16| (1000..=1500).contains(&v) && v % 50 == 0;
        let [y, m, d] = self.date;
        (3200..=12800).contains(&self.speed)
            && self.ticks[0] % 2 == 0
            && (20..=98).contains(&self.ticks[0])
            && !self.ticks.contains(&0)
            && volt(self.vdd_mv)
            && volt(self.vddq_mv)
            && (self.date == [0; 3] || y < 100 && (1..=12).contains(&m) && (1..=31).contains(&d))
            && self.by.iter().all(|c| (0x20..0x7F).contains(c))
    }

    /// Does the profile say the same as XMP and EXPO, wherever they have it? At least one must.
    fn agrees(&self, card: &[u8]) -> bool {
        let shift = usize::from(self.second);
        let xmp = card.get(640..643) == Some(&[0x0C, 0x4A, 0x30]);
        let expo = card.get(832..836) == Some(b"EXPO");
        // Where a format keeps VDD, VDDQ, the length of a tick, and the first of the four timings.
        let places = [(xmp, 705 + 64 * shift, 709 + 64 * shift, 717 + 64 * shift), (expo, 842 + 40 * shift, 846 + 40 * shift, 848 + 40 * shift)];
        let mut found = false;
        for (is, volts, clock, times) in places {
            let tick = u32::from(get16(card, clock));
            if !is || tick == 0 {
                continue;
            }
            found = true;
            let volt = |at: usize| card.get(at).map_or(0, |&b| u16::from(b >> 5) * 1000 + u16::from(b & 31) * 50);
            let same_speed = (2_000_000 / u32::from(self.speed.max(1))).abs_diff(tick) <= 1;
            let same_times = self.ticks.iter().enumerate().all(|(i, &t)| (u32::from(t) * tick).abs_diff(u32::from(get16(card, times + 2 * i))) < tick);
            if volt(volts) != self.vdd_mv || volt(volts + 1) != self.vddq_mv || !same_speed || !same_times {
                return false;
            }
        }
        found
    }

    fn bytes(&self, seal: u32) -> [u8; LEN] {
        let mut b = [0; LEN];
        let (s, [cl, rcd, rp, ras], w) = (self.speed.to_le_bytes(), self.ticks, seal.to_le_bytes());
        let kind = 0x10 | self.source as u8 | u8::from(self.second) << 3;
        let head = [b'O', b'F', b'P', kind, s[0], s[1], cl, rcd, rp, ras, (self.vdd_mv / 10) as u8, (self.vddq_mv / 10) as u8, bcd(self.date[0]), bcd(self.date[1]), bcd(self.date[2])];
        let all = head.iter().chain(&self.by).chain(&w);
        b.iter_mut().zip(all).for_each(|(to, &from)| *to = from);
        let sum = own_sum(&b).to_le_bytes();
        b.iter_mut().skip(LEN - 2).zip(sum).for_each(|(to, from)| *to = from);
        b
    }

    fn from_bytes(b: &[u8]) -> Option<Self> {
        let g = |i: usize| b.get(i).copied().unwrap_or(0);
        let mut by = [0; BY];
        by.iter_mut().zip(b.get(15..15 + BY)?).for_each(|(to, &from)| *to = from);
        let source = match g(3) & 7 {
            0 => Source::NotStated,
            1 => Source::Label,
            2 => Source::Report,
            3 => Source::Card,
            4 => Source::Measured,
            _ => return None,
        };
        let n = Self {
            second: g(3) & 8 != 0,
            source,
            speed: get16(b, 4),
            ticks: [g(6), g(7), g(8), g(9)],
            vdd_mv: u16::from(g(10)) * 10,
            vddq_mv: u16::from(g(11)) * 10,
            date: [from_bcd(g(12))?, from_bcd(g(13))?, from_bcd(g(14))?],
            by,
        };
        (b.get(..3) == Some(b"OFP") && g(3) >> 4 == 1 && own_sum(b) == get16(b, LEN - 2) && n.allowed()).then_some(n)
    }
}

/// Looks at the 32 bytes. The profile comes too, if it is healthy.
#[must_use]
pub fn look(card: &[u8]) -> (State, Option<Native>) {
    let Some(b) = card.get(AT..AT + LEN) else { return (State::Taken, None) };
    if has_user_profile_behind(card) {
        return (State::Taken, None);
    }
    if b.iter().all(|&x| x == 0) {
        return (State::Empty, None);
    }
    if !letters(b) {
        return (State::Taken, None);
    }
    let Some(n) = Native::from_bytes(b) else { return (State::Damaged, None) };
    let seal = u32::from(get16(b, 26)) | u32::from(get16(b, 28)) << 16;
    let state = if seal != crc32(area(card)) {
        State::Changed
    } else if n.agrees(card) {
        State::Right
    } else {
        State::Contradicts
    };
    (state, Some(n))
}

/// Writes the profile behind XMP and EXPO, and seals them. It changes only the 32 bytes.
///
/// # Errors
/// See [`Refusal`]. The card is then as it was.
pub fn put(card: &mut [u8], n: &Native) -> Result<(), Refusal> {
    if !base_ok(card) || check(card) != 15 {
        return Err(Refusal::Card);
    }
    if look(card).0 == State::Taken {
        return Err(Refusal::Taken);
    }
    if !n.allowed() {
        return Err(Refusal::Value);
    }
    if !n.agrees(card) {
        return Err(Refusal::Contradicts);
    }
    let new = n.bytes(crc32(area(card)));
    let place = card.get_mut(AT..AT + LEN).ok_or(Refusal::Card)?;
    let mut old = [0; LEN];
    old.copy_from_slice(place);
    place.copy_from_slice(&new);
    if has_user_profile_behind(card) {
        if let Some(p) = card.get_mut(AT..AT + LEN) {
            p.copy_from_slice(&old);
        }
        return Err(Refusal::Chance);
    }
    Ok(())
}

/// Sets the 32 bytes to zero, if an OFP profile stands there. Says whether one did.
pub fn remove(card: &mut [u8]) -> bool {
    let ours = !matches!(look(card).0, State::Empty | State::Taken);
    if let (true, Some(p)) = (ours, card.get_mut(AT..AT + LEN)) {
        p.fill(0);
    }
    ours
}

const _: () = assert!(AT == AREA + AREA_LEN && 15 + BY + 4 + 2 == LEN);
