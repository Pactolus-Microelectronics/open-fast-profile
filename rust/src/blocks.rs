//! The four sealed blocks of the profile area, and their checksums (section 4.4).

/// First byte of the profile area, and of the XMP 3.0 header.
pub const AREA: usize = 640;
/// Length of the profile area.
pub const AREA_LEN: usize = 320;
/// First byte of the EXPO block.
pub const EXPO: usize = 832;
/// Start and length of the four sealed blocks: XMP header, XMP profile 1,
/// XMP profile 2, EXPO. The last two bytes of each block are its checksum.
pub const BLOCKS: [(usize, usize); 4] = [(AREA, 64), (AREA + 64, 64), (AREA + 128, 64), (EXPO, 128)];
/// XMP header positions 7, 8 and 9. Their meaning is not confirmed.
pub const UNCONFIRMED_HEADER_7_9: [u8; 3] = [0x01, 0x03, 0x12];

/// The calculated and the stored checksum of one block.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Seal {
    /// Checksum calculated from the bytes now.
    pub calculated: u16,
    /// Checksum stored in the block.
    pub stored: u16,
}

/// CRC with 16 bits: polynomial 0x1021, start value 0, no reflection.
pub fn crc16(data: &[u8]) -> u16 {
    data.iter().fold(0, |crc, &b| (0..8).fold(crc ^ u16::from(b) << 8, |c, _| if c & 0x8000 != 0 { c << 1 ^ 0x1021 } else { c << 1 }))
}

/// The 16-bit number at a position, low byte first. 0 if it isn't there.
pub fn get16(b: &[u8], at: usize) -> u16 {
    b.get(at..).and_then(|b| b.first_chunk()).map_or(0, |two| u16::from_le_bytes(*two))
}

/// One byte for a voltage (section 4.1).
pub const fn volts(mv: u16) -> u8 {
    (((mv / 1000) << 5) | ((mv % 1000) / 50)) as u8
}

/// Write the checksum of all but the last two bytes into the last two bytes.
pub fn seal(block: &mut [u8]) {
    let n = block.len().saturating_sub(2);
    let c = crc16(block.get(..n).unwrap_or(&[]));
    if let Some(s) = block.get_mut(n..n + 2) {
        s.copy_from_slice(&c.to_le_bytes());
    }
}

/// Recalculate all four checksums.
pub fn seals(card: &[u8]) -> [Seal; 4] {
    BLOCKS.map(|(at, len)| {
        let b = card.get(at..at + len).unwrap_or(&[]);
        let n = b.len().saturating_sub(2);
        Seal { calculated: crc16(b.get(..n).unwrap_or(&[])), stored: get16(b, n) }
    })
}

/// Mask of the blocks whose checksum matches, one bit for each of [`BLOCKS`].
/// A card shorter than 1,024 bytes has no healthy block. An unused block (all
/// zero) counts as healthy, because the checksum of zeros is zero.
pub fn check(card: &[u8]) -> u8 {
    if card.len() < 1024 {
        return 0;
    }
    seals(card).iter().enumerate().fold(0, |m, (i, s)| m | (u8::from(s.calculated == s.stored) << i))
}

/// Does the card have an XMP user profile in bytes 960..=1023? They stand behind the profile
/// area, so no OFP file can show it, and a reader must tell the person (section 5 of `SPEC.md`).
pub fn has_user_profile_behind(card: &[u8]) -> bool {
    let block = card.get(960..1022).unwrap_or(&[]);
    block.iter().any(|&b| b != 0) && crc16(block) == get16(card, 1022)
}

/* ---- only for this crate ---- */

/// [`BLOCKS`] again, but counted from the start of the profile area.
pub(crate) const SEALED: [(usize, usize); 4] = [(0, 64), (64, 64), (128, 64), (192, 128)];
/// The voltages that have a key.
pub(crate) fn on_voltage(i: usize) -> bool {
    matches!(i, 64..=66 | 68 | 128..=130 | 132 | 202..=204 | 242..=244)
}
pub(crate) fn on_checksum(i: usize) -> bool {
    SEALED.iter().any(|&(at, len)| i == at + len - 1 || i == at + len - 2)
}
/// The table of section 3.5: must an `[[unknown]]` leave this byte alone, or not give it this value?
/// `expo` says if the file writes EXPO, and `second` if it writes profile 2 there.
pub(crate) fn forbidden(i: usize, value: u8, expo: bool, second: bool) -> bool {
    let clock = matches!(i, 69 | 70 | 133 | 134 | 206 | 207 | 246 | 247);
    let letter = matches!(i, 0..=2 | 192..=195);
    let user_voltage = matches!(i, 256..=258 | 260);
    let third_profile = i == 3 && value & 4 != 0;
    on_checksum(i) || on_voltage(i) || clock || letter || third_profile || (i >= EXPO - AREA && !expo) || (user_voltage && !second)
}
/// The finished card of section 3.5: does it hold EXPO, and would the same bytes also be XMP profile 3 or an XMP user
/// profile, with a right checksum? `area` is the whole profile area.
pub(crate) fn also_xmp(area: &[u8]) -> bool {
    let xmp = |at: usize| {
        let (block, sum) = (area.get(at..at + 62).unwrap_or(&[]), get16(area, at + 62));
        block.iter().any(|&b| b != 0) && crc16(block) == sum
    };
    area.get(192..196) == Some(b"EXPO") && (xmp(192) || xmp(256))
}
/// Is this a DDR5 card of 1,024 bytes with the right base checksum (section 4)?
pub(crate) fn base_ok(card: &[u8]) -> bool {
    card.len() == 1024 && card.get(2) == Some(&0x12) && crc16(card.get(..510).unwrap_or(&[])) == get16(card, 510)
}
