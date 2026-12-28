//! From the values of a file to the bytes on a card (section 4 of SPEC.md).

use crate::blocks::{AREA, AREA_LEN, EXPO, SEALED, UNCONFIRMED_HEADER_7_9, also_xmp, base_ok, seal, volts};
use crate::error::{Error, ErrorKind as K, Origin, no};
use crate::keys::{AMD, BOOST, FINE, FINE_1, File, INTEL, NAME, RATE, REQUIRED, TAA, TCK, VDD, VDDQ, VMC, VPP, XMP_FINE};
use crate::parse::parse;

const XMP: usize = AREA;

/// Write an OFP file into bytes 640..=959 of a card, as XMP and as EXPO.
/// Returns where every one of the 320 bytes came from.
///
/// # Errors
/// Refuses what section 6 of the specification lists, and then changes nothing.
pub fn write(text: &str, card: &mut [u8]) -> Result<[Origin; AREA_LEN], Error> {
    if !base_ok(card) {
        return no(0, K::Card);
    }
    let file = parse(text)?;
    let (mut b, mut o) = ([0; AREA_LEN], [Origin::Empty; AREA_LEN]);
    write_file(&file, card, &mut Pen { b: &mut b, o: &mut o })?;
    if also_xmp(&b) {
        return no(0, K::Ambiguous);
    }
    if let Some(area) = card.get_mut(AREA..AREA + AREA_LEN) {
        area.copy_from_slice(&b);
    }
    Ok(o)
}

/// Writes bytes into the profile area, and next to each one where it came from.
/// Positions are counted from byte 640.
pub(crate) struct Pen<'a> {
    pub(crate) b: &'a mut [u8; AREA_LEN],
    pub(crate) o: &'a mut [Origin; AREA_LEN],
}
impl Pen<'_> {
    fn put(&mut self, at: usize, bytes: &[u8], from: Origin) {
        for (i, v) in bytes.iter().enumerate() {
            if let (Some(b), Some(o)) = (self.b.get_mut(at + i), self.o.get_mut(at + i)) {
                (*b, *o) = (*v, from);
            }
        }
    }
}

/// The whole of section 4 on an empty area. `card` only gives the values of the public half.
/// The last check of section 3.5 isn't here, because a reader also uses this for a card that isn't finished yet.
pub(crate) fn write_file(file: &File, card: &[u8], pen: &mut Pen) -> Result<(), Error> {
    let pad = [file.pad.unwrap_or(b' ')];
    for f in [INTEL, AMD].into_iter().filter(|f| file.formats >> (f - 1) & 1 == 1) {
        let mut here = 0; // one bit for each profile in this format
        if f == INTEL {
            for i in 14..62 {
                pen.put(i, &pad, Origin::Rule);
            }
        }
        for (n, p) in file.p.iter().enumerate().filter(|&(n, _)| file.writes(f, n)) {
            here |= 1 << n;
            let v = |k| p.value(f, k, card).ok_or(Error { line: p.line, kind: K::Value });
            if REQUIRED.into_iter().any(|k| p.get(f, k).is_none()) {
                return no(p.line, K::Missing);
            }
            let at = if f == INTEL { 64 + 64 * n } else { EXPO - XMP + 10 + 40 * n };
            let (volt, clock, times) = if f == INTEL { (&[VPP, VDD, VDDQ][..], 5, 13) } else { (&[VDD, VDDQ, VPP][..], 4, 6) };
            for (i, &k) in volt.iter().enumerate() {
                let (mv, from) = v(k)?;
                pen.put(at + i, &[volts(mv)], from);
            }
            let mut num = |pos: usize, k: usize| v(k).map(|(x, from)| pen.put(at + pos, &x.to_le_bytes(), from));
            num(clock, TCK)?;
            for i in 0..9 {
                num(times + 2 * i, TAA + i)?;
            }
            let fine = v(FINE)?.0 == 1;
            if fine {
                for i in 0..8 {
                    if f == AMD {
                        num(24 + 2 * i, FINE_1 + i)?;
                    } else if let Some(&t) = XMP_FINE.get(i) {
                        num(31 + 3 * i, FINE_1 + t)?;
                    }
                }
            }
            if f == INTEL {
                if fine {
                    for (i, t) in XMP_FINE.iter().enumerate() {
                        pen.put(at + 33 + 3 * i, &[card.get(72 + 3 * t).copied().unwrap_or(0)], Origin::Card);
                    }
                }
                let (mv, from) = v(VMC)?;
                pen.put(at + 4, &[volts(mv)], from);
                for (i, m) in p.latencies().to_le_bytes().iter().take(5).enumerate() {
                    pen.put(at + 7 + i, &[*m], if *m == 0 { Origin::Empty } else { Origin::File });
                }
                for (pos, k) in [(59, BOOST), (60, RATE)] {
                    let (x, from) = v(k)?;
                    pen.put(at + pos, &[x as u8], from);
                }
                let (name, len) = p.name.unwrap_or_default();
                pen.put(14 + NAME * n, name.get(..len).unwrap_or(&[]), Origin::File);
            } else if fine {
                let flags = pen.b.get(EXPO - XMP + 6).copied().unwrap_or(0) | 1 << (4 * n);
                pen.put(EXPO - XMP + 6, &[flags], Origin::Rule);
            }
        }
        if here == 0 {
            return no(file.p[0].line, K::Profiles);
        }
        if f == INTEL {
            pen.put(0, &[0x0C, 0x4A, 0x30], Origin::Marker);
            pen.put(3, &[here], Origin::File);
            match file.pmic {
                Some(id) => pen.put(5, &id, Origin::File),
                None => pen.put(5, card.get(198..200).unwrap_or(&[]), Origin::Card),
            }
            pen.put(7, &UNCONFIRMED_HEADER_7_9, Origin::Unknown);
        } else {
            let at = EXPO - XMP;
            pen.put(at, b"EXPO", Origin::Marker);
            pen.put(at + 4, &[file.revision.unwrap_or(0x10)], if file.revision.is_some() { Origin::File } else { Origin::Marker });
            pen.put(at + 5, &[(here & 1) * 0x03 + (here >> 1) * 0x30], Origin::File);
        }
    }
    for (i, u) in file.unknown.iter().enumerate() {
        if let Some(v) = u {
            pen.put(i, &[*v], Origin::Unknown);
        }
    }
    for (at, len) in SEALED {
        if let Some(b) = pen.b.get_mut(at..at + len) {
            seal(b);
            if b.iter().any(|&x| x != 0) {
                for o in pen.o.iter_mut().skip(at + len - 2).take(2) {
                    *o = Origin::Checksum;
                }
            }
        }
    }
    Ok(())
}
