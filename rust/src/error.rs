//! Where a written byte came from, and why a file or a card is refused.

use core::fmt;

/// Where a written byte came from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Origin {
    /// Unused, zero.
    #[default]
    Empty = 0,
    /// Worked out from a value in the file.
    File = 1,
    /// Copied from the public half of the card.
    Card = 2,
    /// A rule of the specification.
    Rule = 3,
    /// A fixed marker of the format.
    Marker = 4,
    /// Nobody has explained this byte in public.
    Unknown = 5,
    /// A checksum.
    Checksum = 6,
}

/// Why a file or a card is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum ErrorKind {
    /// The card isn't a healthy DDR5 card of 1,024 bytes.
    Card = 1,
    /// `ofp = "0.1"` must be the first key.
    Version = 2,
    /// This line has a form that OFP doesn't know.
    Form = 3,
    /// OFP doesn't know this key or table here.
    Name = 4,
    /// This key or table is there twice.
    Twice = 5,
    /// The value has the wrong type or is out of range.
    Value = 6,
    /// A required key is missing.
    Missing = 7,
    /// There must be one or two profiles, and one in each format.
    Profiles = 8,
    /// The card has no XMP and no EXPO.
    NoProfile = 9,
    /// The output has no room for the file.
    Room = 10,
    /// The card holds a voltage that the format doesn't allow.
    Voltage = 11,
    /// An `[[unknown]]` writes a byte that section 3.5 of the specification forbids.
    Forbidden = 12,
    /// The card holds a byte that has no key, and that no `[[unknown]]` may write.
    Foreign = 13,
    /// The finished card would hold EXPO and, in the same bytes, an XMP profile that
    /// the file doesn't name (section 3.5). Another `tras_ps` in `[profile.expo]` helps.
    Ambiguous = 14,
}

/// A refusal, with the line of the file (0 if no line is to blame).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error {
    /// Line number, counted from 1.
    pub line: u32,
    /// The reason.
    pub kind: ErrorKind,
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.line > 0 {
            write!(f, "line {}: ", self.line)?;
        }
        f.write_str(match self.kind {
            ErrorKind::Card => "this isn't a healthy DDR5 card of 1,024 bytes",
            ErrorKind::Version => "the file must start with ofp = \"0.1\"",
            ErrorKind::Form => "OFP doesn't know this form",
            ErrorKind::Name => "OFP doesn't know this key or table here",
            ErrorKind::Twice => "this is in the file twice",
            ErrorKind::Value => "this value isn't allowed",
            ErrorKind::Missing => "a required key is missing",
            ErrorKind::Profiles => "a file needs one or two profiles, and one in each format",
            ErrorKind::NoProfile => "the card has no XMP profile and no EXPO profile",
            ErrorKind::Room => "there isn't enough room for the file",
            ErrorKind::Voltage => "the card holds a voltage that OFP doesn't allow",
            ErrorKind::Forbidden => "this [[unknown]] writes a byte that it must not touch",
            ErrorKind::Foreign => "the card holds something that OFP can't describe, such as XMP profile 3",
            ErrorKind::Ambiguous => "the bytes of EXPO would also be another XMP profile, with a right checksum",
        })
    }
}
impl core::error::Error for Error {}
/// Short for `Err`, because every refusal needs it.
pub(crate) const fn no<T>(line: u32, kind: ErrorKind) -> Result<T, Error> {
    Err(Error { line, kind })
}
