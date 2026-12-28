//! From the bytes on a card to an OFP file (section 5 of SPEC.md).

use crate::blocks::{AREA, AREA_LEN, also_xmp, base_ok, check, forbidden, get16, on_checksum, on_voltage};
use crate::error::{Error, ErrorKind as K, Origin, no};
use crate::keys::{AMD, BOOST, BOTH, FINE, FINE_1, File, INTEL, NAME, Profile, RATE, SKIP, TAA, TCK, VDD, VDDQ, VMC, VPP, XMP_FINE, allowed};
use crate::print::print;
use crate::write::{Pen, write_file};
use core::fmt::Write;

/// Read the profiles of a card and write them down as an OFP file. Returns how
/// many bytes had to go into `[[unknown]]`.
///
/// # Errors
/// Refuses a card that isn't healthy, that has no profile, or that holds something
/// which OFP can't describe, such as a voltage of 1.55 V or XMP profile 3. If `out`
/// has no room for the whole file, the error is
/// [`ErrorKind::Room`](crate::ErrorKind::Room), and a part of the file is already in `out`.
///
/// The file can't show an XMP user profile in bytes 960 to 1023. Ask
/// [`has_user_profile_behind()`](crate::has_user_profile_behind()), and tell the person.
pub fn read(card: &[u8], out: &mut dyn Write) -> Result<u16, Error> {
    if !base_ok(card) {
        return no(0, K::Card);
    }
    let area = card.get(AREA..AREA + AREA_LEN).unwrap_or(&[]);
    let used = |f: usize, n: usize| {
        let (at, clock, mark, letters) = if f == INTEL { (64 + 64 * n, 5, 0, &[0x0C, 0x4A, 0x30][..]) } else { (202 + 40 * n, 4, 192, &b"EXPO"[..]) };
        (area.get(mark..mark + letters.len()) == Some(letters) && get16(area, at + clock) != 0).then_some(area.get(at..).unwrap_or(&[]))
    };
    let both = |f| used(f, 0).or(used(f, 1)).is_some();
    let (x, e) = (both(INTEL), both(AMD));
    if !x && !e {
        return no(0, K::NoProfile);
    }
    if check(card) != 15 {
        return no(0, K::Card);
    }
    if also_xmp(area) {
        return no(0, K::Ambiguous);
    }
    let mut file = File::new();
    file.formats = u8::from(x) | u8::from(e) << 1;
    file.count = if used(INTEL, 1).or(used(AMD, 1)).is_some() { 2 } else { 1 };
    if x {
        let names = area.get(14..62).unwrap_or(&[]);
        let pad = if names.contains(&0) { 0 } else { b' ' };
        file.pad = (pad == 0).then_some(0);
        file.pmic = area.get(5..7).filter(|p| Some(*p) != card.get(198..200)).and_then(|p| p.try_into().ok());
        for (p, raw) in file.p.iter_mut().take(file.count).zip(names.chunks(NAME)) {
            let len = raw.iter().rposition(|&c| c != pad).map_or(0, |i| i + 1);
            let raw = raw.get(..len).unwrap_or(&[]);
            if raw.iter().all(|c| (0x20..0x7F).contains(c) && *c != b'"' && *c != b'\\') {
                let mut name = [0; NAME];
                name.iter_mut().zip(raw).for_each(|(a, b)| *a = *b);
                p.name = Some((name, len));
            }
        }
    }
    if e {
        file.revision = area.get(196).copied().filter(|&r| r != 0x10 && r >> 4 < 10 && r & 15 < 10);
    }
    let named = file.p;
    let count = file.count;
    let profiles = |fine: u8| {
        let mut both = named;
        for (n, p) in both.iter_mut().enumerate().take(count) {
            let mut table = BOTH; // the first format that has this profile gives the shared values
            for (f, there) in [(INTEL, x), (AMD, e)] {
                match used(f, n) {
                    Some(raw) => {
                        read_profile(p, f, if table == BOTH { BOTH } else { f }, raw, card, fine & bit(f, n) != 0);
                        table = f;
                    }
                    None if there => p.t[f].put(SKIP, 1),
                    None => {}
                }
            }
        }
        both
    };
    // `fine` is true where that leaves fewer unknown bytes. So try it, but only where a finer byte isn't 0.
    let mut some = 0;
    for (f, n) in [(INTEL, 0), (INTEL, 1), (AMD, 0), (AMD, 1)] {
        if used(f, n).is_some_and(|raw| (0..8).any(|t| finer(f, t, raw) != 0)) {
            some |= bit(f, n);
        }
    }
    let explained = |file: &File| -> Result<[u8; AREA_LEN], Error> {
        let (mut b, mut o) = ([0; AREA_LEN], [Origin::Empty; AREA_LEN]);
        write_file(file, card, &mut Pen { b: &mut b, o: &mut o })?;
        Ok(b)
    };
    let (mut best, mut fewest) = (0, usize::MAX);
    for fine in (0..16).filter(|fine| fine & !some == 0) {
        file.p = profiles(fine);
        let left = area.iter().zip(explained(&file)?).filter(|&(real, ours)| *real != ours).count();
        if left < fewest {
            (best, fewest) = (fine, left);
        }
    }
    // Whatever the keys of the best try don't explain is said openly.
    file.p = profiles(best);
    let b = explained(&file)?;
    let second = file.writes(AMD, 1);
    let mut unknown = 0;
    for (i, u) in file.unknown.iter_mut().enumerate() {
        if let Some(&v) = area.get(i).filter(|&v| !on_checksum(i) && b.get(i) != Some(v)) {
            if on_voltage(i) {
                return no(0, K::Voltage);
            }
            if forbidden(i, v, e, second) {
                return no(0, K::Foreign);
            }
            *u = Some(v);
            unknown += 1;
        }
    }
    print(&file, out).map_err(|_| Error { line: 0, kind: K::Room })?;
    Ok(unknown)
}

/// One bit for each profile of each format.
const fn bit(f: usize, n: usize) -> u8 {
    1 << (2 * (f - 1) + n)
}
/// The finer timing `t` of a profile's bytes, counted as in the list of keys.
fn finer(f: usize, t: usize, raw: &[u8]) -> u16 {
    if f == AMD { get16(raw, 24 + 2 * t) } else { XMP_FINE.iter().position(|&x| x == t).map_or(0, |i| get16(raw, 31 + 3 * i)) }
}

/// Take the values of one format from its bytes into one table, but only those
/// that the rules don't already give. `fine` says if the file has the finer timings.
fn read_profile(p: &mut Profile, f: usize, table: usize, raw: &[u8], card: &[u8], fine: bool) {
    let byte = |i: usize| raw.get(i).copied().unwrap_or(0);
    let (volt, clock, times) = if f == INTEL { ([1, 2, 0], 5, 13) } else { ([0, 1, 2], 4, 6) };
    let tck = get16(raw, clock).max(1);
    let mv = |b: u8| u32::from(b >> 5) * 1000 + u32::from(b & 31) * 50;
    // The required keys. Speed and ticks aren't on the card, so take numbers that fit this format.
    // First the multiple of 100 that gives this tick. If there is none, one that is near.
    let gives_tck = (32..=128).map(|s| s * 100).find(|s| 2_000_000 / s == u32::from(tck));
    let speed = gives_tck.unwrap_or(((2_000_000 / u32::from(tck) + 50) / 100 * 100).clamp(3200, 12800));
    let ticks = |i: usize| (u32::from(get16(raw, times + 2 * i)) + u32::from(tck) / 2) / u32::from(tck);
    // The nearest even number, and the lower one if two are as near.
    let cl = (u32::from(get16(raw, times)) + u32::from(tck) - 1) / (2 * u32::from(tck)) * 2;
    let base = [speed, cl.clamp(20, 98), ticks(1).clamp(1, 999), ticks(2).clamp(1, 999), ticks(3).clamp(1, 999), mv(byte(volt[0])).clamp(1000, 1500)];
    for (k, v) in base.into_iter().enumerate() {
        if p.get(f, k) != Some(v as u16) {
            p.t[table].put(k, v as u16);
        }
    }
    // Keep a value only if the rules don't already give it.
    let keep = |p: &mut Profile, k: usize, v: u32| {
        let rule = p.value(f, k, card).map(|x| u32::from(x.0));
        if allowed(k, v) && rule != Some(v) {
            p.t[table].put(k, v as u16);
        } else if rule.is_none() {
            p.t[table].put(k, 1); // the rule gives too much; the real bytes become unknown
        }
    };
    for (i, k) in [VDD, VDDQ, VPP].into_iter().enumerate() {
        keep(p, k, mv(byte(volt[i])));
    }
    keep(p, TCK, tck.into());
    for i in 0..9 {
        keep(p, TAA + i, get16(raw, times + 2 * i).into());
    }
    // `fine` differs between the formats on many cards, so it is never shared.
    if fine != (f == AMD) {
        p.t[f].put(FINE, fine.into());
    }
    if fine {
        for t in 0..8 {
            keep(p, FINE_1 + t, finer(f, t, raw).into());
        }
    }
    if f == INTEL {
        keep(p, VMC, mv(byte(4)));
        keep(p, RATE, byte(60).into());
        keep(p, BOOST, byte(59).into());
        let mask = (0..5).fold(0, |m, i| m | u64::from(byte(7 + i)) << (8 * i));
        if mask != p.latencies() {
            p.t[table].cl_list = mask;
        }
    }
}
