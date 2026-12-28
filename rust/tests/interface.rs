//! The public interface. Other programs are built on these names, types and
//! numbers (Keyway passes the numbers through a C interface), so a change here
//! breaks them. Most of this file is checked by the compiler.
use core::fmt::Write;
use ofp::{Error, ErrorKind, Origin, Seal};

const _: fn(&str, &mut [u8]) -> Result<[Origin; 320], Error> = ofp::write;
const _: fn(&[u8], &mut dyn Write) -> Result<u16, Error> = ofp::read;
const _: fn(&[u8]) -> u8 = ofp::check;
const _: fn(&[u8]) -> [Seal; 4] = ofp::seals;
const _: fn(&mut [u8]) = ofp::seal;
const _: fn(&[u8]) -> u16 = ofp::crc16;
const _: fn(&[u8], usize) -> u16 = ofp::get16;
const _: u8 = ofp::volts(1250);
const _: Seal = Seal { calculated: 0, stored: 0 };

#[test]
fn numbers() {
    assert_eq!((ofp::AREA, ofp::AREA_LEN, ofp::EXPO), (640, 320, 832));
    assert_eq!(ofp::BLOCKS, [(640, 64), (704, 64), (768, 64), (832, 128)]);
    assert_eq!(ofp::UNCONFIRMED_HEADER_7_9, [1, 3, 0x12]);

    use Origin::*;
    assert_eq!([Empty, File, Card, Rule, Marker, Unknown, Checksum].map(|o| o as u8), [0, 1, 2, 3, 4, 5, 6]);
    assert_eq!(Origin::default(), Empty);

    use ErrorKind as K;
    let kinds = [K::Card, K::Version, K::Form, K::Name, K::Twice, K::Value, K::Missing, K::Profiles, K::NoProfile, K::Room, K::Voltage, K::Forbidden, K::Foreign, K::Ambiguous];
    assert_eq!(kinds.map(|k| k as u8), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
}

#[test]
fn an_error_is_a_sentence_with_its_line() {
    let error: &dyn std::error::Error = &Error { line: 7, kind: ErrorKind::Twice };
    assert_eq!(error.to_string(), "line 7: this is in the file twice");
    assert_eq!(Error { line: 0, kind: ErrorKind::NoProfile }.to_string(), "the card has no XMP profile and no EXPO profile");
}
