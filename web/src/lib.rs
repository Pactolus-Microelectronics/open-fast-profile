//! The crate `ofp` for a browser page, without any glue generator.
//!
//! All data goes through three fixed areas in this module's memory. The page asks
//! for their addresses once, copies bytes into them, and then passes only
//! *lengths*. No function here takes an address, and every length is checked by
//! `get(..len)`, so a wrong number gives a refusal and never a wild read.

use std::fmt::{self, Write};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Longest OFP file that the page handles, and room for any file that `read` writes.
const TEXT: usize = 65_536;
/// A card has 1,024 bytes. One more, so that a file that is too long is still
/// seen, and refused, by the crate itself.
const CARD: usize = 1_025;
/// The profile area, bytes 640 to 959.
const AREA: usize = 320;
/// Refusals that only this wrapper knows. The crate's own kinds start at 1.
const NOT_UTF8: u32 = 100;
const TOO_LONG: u32 = 101;

struct Io {
    text: [u8; TEXT],
    card: [u8; CARD],
    origins: [u8; AREA],
    /// Bytes of `text` that the last `read` filled.
    filled: usize,
    /// Bytes that the last `read` had to put into `[[unknown]]`.
    unknown: u32,
}

/// A page has one thread, so nobody ever waits for this lock. It is here because
/// it needs no unsafe code.
static IO: Mutex<Io> = Mutex::new(Io { text: [0; TEXT], card: [0; CARD], origins: [0; AREA], filled: 0, unknown: 0 });

fn io() -> MutexGuard<'static, Io> {
    IO.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 0 is success. Otherwise the kind of the refusal, and the line of the file above it.
fn code(e: ofp::Error) -> u32 {
    e.kind as u32 | u32::from(e.line) << 8
}

/// Writes into a fixed area and stops when it is full.
struct Pen<'a>(&'a mut [u8], usize);
impl Write for Pen<'_> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let end = self.1 + s.len();
        self.0.get_mut(self.1..end).ok_or(fmt::Error)?.copy_from_slice(s.as_bytes());
        self.1 = end;
        Ok(())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn text_at() -> *const u8 {
    io().text.as_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn text_room() -> usize {
    TEXT
}
#[unsafe(no_mangle)]
pub extern "C" fn card_at() -> *const u8 {
    io().card.as_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn card_room() -> usize {
    CARD
}
#[unsafe(no_mangle)]
pub extern "C" fn origins_at() -> *const u8 {
    io().origins.as_ptr()
}

/// Writes the file in `text` on the card in `card`, and fills `origins`.
/// After a refusal the card is as it was.
#[unsafe(no_mangle)]
pub extern "C" fn write(text_len: usize, card_len: usize) -> u32 {
    let io = &mut *io();
    let (Some(text), Some(card)) = (io.text.get(..text_len), io.card.get_mut(..card_len)) else { return TOO_LONG };
    let Ok(text) = std::str::from_utf8(text) else { return NOT_UTF8 };
    match ofp::write(text, card) {
        Ok(from) => {
            io.origins = from.map(|o| o as u8);
            0
        }
        Err(e) => code(e),
    }
}

/// Reads the card in `card` into an OFP file in `text`. Its length is `filled()`.
#[unsafe(no_mangle)]
pub extern "C" fn read(card_len: usize) -> u32 {
    let io = &mut *io();
    let Some(card) = io.card.get(..card_len) else { return TOO_LONG };
    let mut pen = Pen(&mut io.text, 0);
    match ofp::read(card, &mut pen) {
        Ok(unknown) => {
            io.filled = pen.1;
            io.unknown = unknown.into();
            0
        }
        Err(e) => code(e),
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn filled() -> usize {
    io().filled
}
#[unsafe(no_mangle)]
pub extern "C" fn unknown() -> u32 {
    io().unknown
}

/// One bit for each of the four blocks whose checksum fits: XMP header, XMP
/// profile 1, XMP profile 2, EXPO.
#[unsafe(no_mangle)]
pub extern "C" fn check(card_len: usize) -> u32 {
    io().card.get(..card_len).map_or(0, |card| ofp::check(card).into())
}
