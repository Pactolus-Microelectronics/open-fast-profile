//! The text of an OFP file, writing it on a card, and reading it from a card.
//! The section numbers refer to SPEC.md.

use crate::blocks::{AREA, AREA_LEN, EXPO, UNCONFIRMED_HEADER_7_9, check, crc16, get16, seal, volts};
use core::fmt::{self, Write};

const XMP: usize = AREA;
const NAME: usize = 16;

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
}

/// A refusal, with the line of the file (0 if no line is to blame).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error {
    /// Line number, counted from 1.
    pub line: u16,
    /// The reason.
    pub kind: ErrorKind,
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.line > 0 {
            write!(f, "line {}: ", self.line)?;
        }
        f.write_str(match self.kind {
            K::Card => "this isn't a healthy DDR5 card of 1,024 bytes",
            K::Version => "the file must start with ofp = \"0.1\"",
            K::Form => "OFP doesn't know this form",
            K::Name => "OFP doesn't know this key or table here",
            K::Twice => "this is in the file twice",
            K::Value => "this value isn't allowed",
            K::Missing => "a required key is missing",
            K::Profiles => "a file needs one or two profiles, and one in each format",
            K::NoProfile => "the card has no XMP profile and no EXPO profile",
            K::Room => "there isn't enough room for the file",
            K::Voltage => "the card holds a voltage that OFP doesn't allow",
        })
    }
}
impl core::error::Error for Error {}
use ErrorKind as K;
const fn no<T>(line: u16, kind: K) -> Result<T, Error> {
    Err(Error { line, kind })
}

/* ---- the keys of a profile ---- */

const SPEED: usize = 0;
const CL: usize = 1;
const TRAS: usize = 4;
const VDD: usize = 5;
const VDDQ: usize = 6;
const VPP: usize = 7;
const VMC: usize = 8;
const TCK: usize = 9;
const TAA: usize = 10;
const TRP_PS: usize = 12;
const TRAS_PS: usize = 13;
const TRC: usize = 14;
const TWR: usize = 15;
const FINE_1: usize = 19;
const TFAW: usize = 23;
const FINE: usize = 27;
const RATE: usize = 28;
const BOOST: usize = 29;
const SKIP: usize = 30;
const KEYS: [&str; 31] = [
    "speed", "cl", "trcd", "trp", "tras", "vdd_mv", "vddq_mv", "vpp_mv", "vmc_mv", "tck_ps", "taa_ps", "trcd_ps", "trp_ps",
    "tras_ps", "trc_ps", "twr_ps", "trfc1_ns", "trfc2_ns", "trfcsb_ns", "trrd_l_ps", "tccd_l_ps", "tccd_l_wr_ps", "tccd_l_wr2_ps",
    "tfaw_ps", "tccd_l_wtr_ps", "tccd_s_wtr_ps", "trtp_ps", "fine", "command_rate", "boost", "skip",
];
/// Keys that must be there.
const REQUIRED: core::ops::RangeInclusive<usize> = SPEED..=VDD;
const fn xmp_only(k: usize) -> bool {
    matches!(k, VMC | RATE | BOOST)
}
fn allowed(k: usize, v: u32) -> bool {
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
const fn latency(c: u32) -> bool {
    c >= 20 && c <= 98 && c % 2 == 0
}
/// The eight finer timings in XMP's order.
const XMP_FINE: [usize; 8] = [0, 2, 3, 5, 6, 1, 7, 4];

/* ---- a file in memory ---- */

const BOTH: usize = 0;
const INTEL: usize = 1;
const AMD: usize = 2;

/// Values of one table: `[[profile]]`, `[profile.xmp]` or `[profile.expo]`.
#[derive(Clone, Copy, Default)]
struct Table {
    seen: bool,
    set: u32,
    v: [u16; KEYS.len()],
    cl_list: u64,
}
impl Table {
    fn get(&self, k: usize) -> Option<u16> {
        if self.set >> k & 1 == 1 { self.v.get(k).copied() } else { None }
    }
    fn put(&mut self, k: usize, v: u16) {
        self.set |= 1 << k;
        if let Some(x) = self.v.get_mut(k) {
            *x = v;
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Profile {
    line: u16,
    name: Option<([u8; NAME], usize)>,
    t: [Table; 3],
}
struct File {
    count: usize,
    p: [Profile; 2],
    formats: u8,
    pmic: Option<[u8; 2]>,
    pad: Option<u8>,
    revision: Option<u8>,
    unknown: [Option<u8>; AREA_LEN],
}
impl File {
    const fn new() -> Self {
        const T: Table = Table { seen: false, set: 0, v: [0; KEYS.len()], cl_list: 0 };
        const P: Profile = Profile { line: 0, name: None, t: [T; 3] };
        Self { count: 0, p: [P; 2], formats: 3, pmic: None, pad: None, revision: None, unknown: [None; AREA_LEN] }
    }
}

impl Profile {
    /// Section 3.3: the format's own table, then the shared one.
    fn get(&self, f: usize, k: usize) -> Option<u16> {
        self.t.get(f)?.get(k).or_else(|| self.t[BOTH].get(k))
    }
    /// Section 3.2: a value and where it comes from. `None` if it is missing
    /// or doesn't fit into 16 bits.
    fn value(&self, f: usize, k: usize, card: &[u8]) -> Option<(u16, Origin)> {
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
    fn skipped(&self, f: usize) -> bool {
        self.t.get(f).is_some_and(|t| t.get(SKIP) == Some(1))
    }
    fn latencies(&self) -> u64 {
        match (self.t[INTEL].cl_list, self.t[BOTH].cl_list) {
            (0, 0) => self.get(INTEL, CL).map_or(0, |c| 1 << (c.saturating_sub(20) / 2).min(39)),
            (0, m) | (m, _) => m,
        }
    }
}
fn of_speed(p: &Profile, f: usize) -> Option<u32> {
    p.get(f, SPEED).map(|s| u32::from(s.max(1)))
}

/* ---- writing (section 4) ---- */

struct Pen<'a> {
    b: &'a mut [u8; AREA_LEN],
    o: &'a mut [Origin; AREA_LEN],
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

fn write_file(file: &File, card: &[u8], pen: &mut Pen) -> Result<(), Error> {
    let pad = [file.pad.unwrap_or(b' ')];
    for f in [INTEL, AMD].into_iter().filter(|f| file.formats >> (f - 1) & 1 == 1) {
        let mut here = 0; // one bit for each profile in this format
        if f == INTEL {
            for i in 14..62 {
                pen.put(i, &pad, Origin::Rule);
            }
        }
        for (n, p) in file.p.iter().take(file.count).enumerate().filter(|(_, p)| !p.skipped(f)) {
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
const SEALED: [(usize, usize); 4] = [(0, 64), (64, 64), (128, 64), (192, 128)];
/// The voltages in the profile area, so that nobody can hide one in `[[unknown]]`.
fn on_voltage(i: usize) -> bool {
    matches!(i, 64..=66 | 68 | 128..=130 | 132 | 202..=204 | 242..=244)
}
fn on_checksum(i: usize) -> bool {
    SEALED.iter().any(|&(at, len)| i == at + len - 1 || i == at + len - 2)
}

fn base_ok(card: &[u8]) -> bool {
    card.len() == 1024 && card.get(2) == Some(&0x12) && crc16(card.get(..510).unwrap_or(&[])) == get16(card, 510)
}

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
    if let Some(area) = card.get_mut(AREA..AREA + AREA_LEN) {
        area.copy_from_slice(&b);
    }
    Ok(o)
}

/* ---- the text (section 3) ---- */

enum Value<'a> {
    Number(u32),
    Text(&'a str),
    Flag(bool),
    List([u32; 64], usize),
}
fn number(s: &str) -> Option<u32> {
    match s.strip_prefix("0x") {
        Some(h) if h.bytes().all(|c| c.is_ascii_hexdigit()) => u32::from_str_radix(h, 16).ok(),
        None if s.bytes().all(|c| c.is_ascii_digit()) && (s.len() == 1 || !s.starts_with('0')) => s.parse().ok(),
        _ => None,
    }
}
fn value(s: &str) -> Option<Value<'_>> {
    if let Some(t) = s.strip_prefix('"').and_then(|t| t.strip_suffix('"')) {
        return t.bytes().all(|c| (0x20..0x7F).contains(&c) && c != b'"' && c != b'\\').then_some(Value::Text(t));
    }
    if let Some(t) = s.strip_prefix('[').and_then(|t| t.strip_suffix(']')) {
        let (mut l, mut n) = ([0; 64], 0);
        for x in t.split(',') {
            *l.get_mut(n)? = number(x.trim_matches(BLANK))?;
            n += 1;
        }
        return Some(Value::List(l, n));
    }
    match s {
        "true" => Some(Value::Flag(true)),
        "false" => Some(Value::Flag(false)),
        _ => number(s).map(Value::Number),
    }
}
const BLANK: [char; 2] = [' ', '\t'];
/// The line without its comment. A `#` inside quotes is not a comment.
fn code(line: &str) -> &str {
    let mut quoted = false;
    for (i, c) in line.char_indices() {
        match c {
            '"' => quoted = !quoted,
            '#' if !quoted => return line.get(..i).unwrap_or(line).trim_matches(BLANK),
            _ => {}
        }
    }
    line.trim_matches(BLANK)
}

#[derive(Clone, Copy, PartialEq)]
enum At {
    Top,
    Profile(usize),
    Xmp,
    Expo,
    Unknown,
    Evidence,
}
#[derive(Default)]
struct Loose {
    line: u16,
    at: Option<u32>,
    bytes: Option<([u32; 64], usize)>,
}
impl Loose {
    fn store(&mut self, file: &mut File) -> Result<(), Error> {
        let line = core::mem::take(&mut self.line);
        if line == 0 {
            return Ok(());
        }
        let (Some(at), Some((b, n))) = (self.at.take(), self.bytes.take()) else { return no(line, K::Missing) };
        for (i, v) in b.iter().take(n).enumerate() {
            let pos = (at as usize).checked_sub(AREA).map(|p| p + i).filter(|&p| !on_checksum(p) && !on_voltage(p));
            match (pos.and_then(|p| file.unknown.get_mut(p)), u8::try_from(*v)) {
                (Some(u), Ok(v)) => *u = Some(v),
                _ => return no(line, K::Value),
            }
        }
        Ok(())
    }
}

fn parse(text: &str) -> Result<File, Error> {
    let mut file = File::new();
    let (mut at, mut started, mut formats) = (At::Top, false, false);
    let (mut xmp, mut expo, mut proof, mut proof_keys) = (false, false, 0_u16, 0_u8);
    let mut loose = Loose::default();
    let mut line = 0_u16;
    for raw in text.lines() {
        line = line.saturating_add(1);
        let s = code(raw);
        if s.is_empty() {
            continue;
        }
        let bad = |kind| Error { line, kind };
        if s.starts_with('[') {
            if !started {
                return no(line, K::Version);
            }
            loose.store(&mut file)?;
            let once = |seen: &mut bool| if core::mem::replace(seen, true) { no(line, K::Twice) } else { Ok(()) };
            at = match s {
                "[[profile]]" => {
                    let p = file.p.get_mut(file.count).ok_or(bad(K::Profiles))?;
                    p.line = line;
                    file.count += 1;
                    At::Profile(BOTH)
                }
                "[profile.xmp]" | "[profile.expo]" => {
                    let f = if s == "[profile.xmp]" { INTEL } else { AMD };
                    let p = file.count.checked_sub(1).and_then(|n| file.p.get_mut(n)).ok_or(bad(K::Profiles))?;
                    once(&mut p.t[f].seen)?;
                    At::Profile(f)
                }
                "[xmp]" => once(&mut xmp).map(|()| At::Xmp)?,
                "[expo]" => once(&mut expo).map(|()| At::Expo)?,
                "[evidence]" if proof != 0 => return no(line, K::Twice),
                "[evidence]" => {
                    proof = line;
                    At::Evidence
                }
                "[[unknown]]" => {
                    loose.line = line;
                    At::Unknown
                }
                _ => return no(line, K::Name),
            };
            continue;
        }
        let (key, v) = s.split_once('=').ok_or(bad(K::Form))?;
        let key = key.trim_matches(BLANK);
        if key.is_empty() || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
            return no(line, K::Form);
        }
        let v = value(v.trim_matches(BLANK)).ok_or(bad(K::Form))?;
        if !started {
            if !matches!((key, &v), ("ofp", Value::Text("0.1"))) {
                return no(line, K::Version);
            }
            started = true;
            continue;
        }
        let wrong = bad(K::Value);
        let twice = |already: bool| if already { no(line, K::Twice) } else { Ok(()) };
        match at {
            At::Top => match (key, v) {
                ("formats", v) => {
                    twice(core::mem::replace(&mut formats, true))?;
                    file.formats = match v {
                        Value::Text("xmp+expo") => 3,
                        Value::Text("xmp") => 1,
                        Value::Text("expo") => 2,
                        _ => return Err(wrong),
                    };
                }
                ("ofp", _) => return no(line, K::Twice),
                _ => return no(line, K::Name),
            },
            At::Profile(f) => {
                let p = file.count.checked_sub(1).and_then(|n| file.p.get_mut(n)).ok_or(bad(K::Profiles))?;
                if key == "name" && f == BOTH {
                    twice(p.name.is_some())?;
                    let Value::Text(t) = v else { return Err(wrong) };
                    let mut name = [0; NAME];
                    name.get_mut(..t.len()).ok_or(wrong)?.copy_from_slice(t.as_bytes());
                    p.name = Some((name, t.len()));
                } else if key == "cl_list" && f != AMD {
                    twice(p.t[f].cl_list != 0)?;
                    let Value::List(l, n) = v else { return Err(wrong) };
                    for c in l.iter().take(n) {
                        if !latency(*c) {
                            return Err(wrong);
                        }
                        p.t[f].cl_list |= 1 << ((c - 20) / 2);
                    }
                } else {
                    let k = KEYS.iter().position(|k| *k == key).filter(|&k| if k == SKIP { f != BOTH } else { f != AMD || !xmp_only(k) }).ok_or(bad(K::Name))?;
                    twice(p.t[f].get(k).is_some())?;
                    let x = match v {
                        Value::Flag(b) if matches!(k, FINE | SKIP) => u32::from(b),
                        Value::Number(x) if !matches!(k, FINE | SKIP) => x,
                        _ => return Err(wrong),
                    };
                    if !allowed(k, x) {
                        return Err(wrong);
                    }
                    p.t[f].put(k, x as u16);
                }
            }
            At::Xmp => match (key, v) {
                ("pmic", v) => {
                    twice(file.pmic.is_some())?;
                    let Value::List([a, b, ..], 2) = v else { return Err(wrong) };
                    let byte = |x| u8::try_from(x).map_err(|_| wrong);
                    file.pmic = Some([byte(a)?, byte(b)?]);
                }
                ("pad", v) => {
                    twice(file.pad.is_some())?;
                    file.pad = match v {
                        Value::Number(0) => Some(0),
                        Value::Number(32) => Some(32),
                        _ => return Err(wrong),
                    };
                }
                _ => return no(line, K::Name),
            },
            At::Expo => {
                if key != "revision" {
                    return no(line, K::Name);
                }
                twice(file.revision.is_some())?;
                file.revision = match v {
                    Value::Text(t) => match t.as_bytes() {
                        [a @ b'0'..=b'9', b'.', b @ b'0'..=b'9'] => Some((a - b'0') << 4 | (b - b'0')),
                        _ => return Err(wrong),
                    },
                    _ => return Err(wrong),
                };
            }
            At::Unknown => match (key, v) {
                ("at", v) => {
                    twice(loose.at.is_some())?;
                    let Value::Number(x) = v else { return Err(wrong) };
                    loose.at = Some(x);
                }
                ("bytes", v) => {
                    twice(loose.bytes.is_some())?;
                    let Value::List(l, n) = v else { return Err(wrong) };
                    loose.bytes = Some((l, n));
                }
                _ => return no(line, K::Name),
            },
            At::Evidence => {
                let i = ["kind", "by", "date", "source", "note"].iter().position(|k| *k == key).ok_or(bad(K::Name))?;
                twice(proof_keys >> i & 1 == 1)?;
                proof_keys |= 1 << i;
                match v {
                    Value::Text(t) if i != 0 || matches!(t, "label" | "report" | "card" | "measured") => {}
                    _ => return Err(wrong),
                }
            }
        }
    }
    loose.store(&mut file)?;
    if !started {
        return no(line.max(1), K::Version);
    }
    if file.count == 0 {
        return no(line, K::Profiles);
    }
    if proof != 0 && proof_keys & 1 == 0 {
        return no(proof, K::Missing);
    }
    Ok(file)
}

/* ---- reading (section 5) ---- */

/// Read the profiles of a card and write them down as an OFP file. Returns how
/// many bytes had to go into `[[unknown]]`.
///
/// # Errors
/// Refuses a card that isn't healthy or that has no profile.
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
    for (n, p) in file.p.iter_mut().take(file.count).enumerate() {
        let mut table = BOTH; // the first format that has this profile gives the shared values
        for (f, there) in [(INTEL, x), (AMD, e)] {
            match used(f, n) {
                Some(raw) => {
                    read_profile(p, f, if table == BOTH { BOTH } else { f }, raw, card);
                    table = f;
                }
                None if there => p.t[f].put(SKIP, 1),
                None => {}
            }
        }
    }
    // Whatever the keys above don't explain is said openly.
    let (mut b, mut o) = ([0; AREA_LEN], [Origin::Empty; AREA_LEN]);
    write_file(&file, card, &mut Pen { b: &mut b, o: &mut o })?;
    let mut unknown = 0;
    for (i, u) in file.unknown.iter_mut().enumerate() {
        if let Some(&v) = area.get(i).filter(|&v| !on_checksum(i) && b.get(i) != Some(v)) {
            if on_voltage(i) {
                return no(0, K::Voltage);
            }
            *u = Some(v);
            unknown += 1;
        }
    }
    print(&file, out).map_err(|_| Error { line: 0, kind: K::Room })?;
    Ok(unknown)
}

/// Take the values of one format from its bytes into one table, but only those
/// that the rules don't already give.
fn read_profile(p: &mut Profile, f: usize, table: usize, raw: &[u8], card: &[u8]) {
    let byte = |i: usize| raw.get(i).copied().unwrap_or(0);
    let (volt, clock, times) = if f == INTEL { ([1, 2, 0], 5, 13) } else { ([0, 1, 2], 4, 6) };
    let tck = get16(raw, clock).max(1);
    let mv = |b: u8| u32::from(b >> 5) * 1000 + u32::from(b & 31) * 50;
    if table == BOTH {
        let speed = ((2_000_000 / u32::from(tck) + 50) / 100 * 100).clamp(3200, 12800);
        let ticks = |i: usize| (u32::from(get16(raw, times + 2 * i)) + u32::from(tck) / 2) / u32::from(tck);
        let base = [speed, (ticks(0) / 2 * 2).clamp(20, 98), ticks(1).clamp(1, 999), ticks(2).clamp(1, 999), ticks(3).clamp(1, 999), mv(byte(volt[0])).clamp(1000, 1500)];
        for (k, v) in base.into_iter().enumerate() {
            p.t[BOTH].put(k, v as u16);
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
    let fine = |t: usize| if f == AMD { get16(raw, 24 + 2 * t) } else { XMP_FINE.iter().position(|&x| x == t).map_or(0, |i| get16(raw, 31 + 3 * i)) };
    let has = (0..8).any(|t| fine(t) != 0);
    // `fine` differs between the formats on many cards, so it is never shared.
    if has != (f == AMD) {
        p.t[f].put(FINE, has.into());
    }
    if has {
        for t in 0..8 {
            keep(p, FINE_1 + t, fine(t).into());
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

fn print(file: &File, w: &mut dyn Write) -> fmt::Result {
    writeln!(w, "ofp = \"0.1\"")?;
    if file.formats != 3 {
        writeln!(w, "formats = \"{}\"", if file.formats == 1 { "xmp" } else { "expo" })?;
    }
    for p in file.p.iter().take(file.count) {
        writeln!(w, "\n[[profile]]")?;
        if let Some(name) = p.name.as_ref().filter(|n| n.1 > 0).and_then(|(n, l)| core::str::from_utf8(n.get(..*l)?).ok()) {
            writeln!(w, "name = \"{name}\"")?;
        }
        for (t, head) in p.t.iter().zip(["", "\n[profile.xmp]\n", "\n[profile.expo]\n"]) {
            if t.set == 0 && t.cl_list == 0 {
                continue;
            }
            w.write_str(head)?;
            for (k, key) in KEYS.iter().enumerate() {
                match t.get(k) {
                    Some(v) if matches!(k, FINE | SKIP) => writeln!(w, "{key} = {}", v == 1)?,
                    Some(v) => writeln!(w, "{key} = {v}")?,
                    None => {}
                }
            }
            if t.cl_list != 0 {
                w.write_str("cl_list = [")?;
                let mut first = true;
                for c in (0..40).filter(|i| t.cl_list >> i & 1 == 1) {
                    write!(w, "{}{}", if core::mem::take(&mut first) { "" } else { ", " }, 20 + 2 * c)?;
                }
                writeln!(w, "]")?;
            }
        }
    }
    if file.pmic.is_some() || file.pad.is_some() {
        writeln!(w, "\n[xmp]")?;
        if let Some([a, b]) = file.pmic {
            writeln!(w, "pmic = [0x{a:02X}, 0x{b:02X}]")?;
        }
        if let Some(p) = file.pad {
            writeln!(w, "pad = {p}")?;
        }
    }
    if let Some(r) = file.revision {
        writeln!(w, "\n[expo]\nrevision = \"{}.{}\"", r >> 4, r & 15)?;
    }
    let mut run = 0;
    for (i, u) in file.unknown.iter().enumerate() {
        match u {
            Some(v) if run == 0 => {
                write!(w, "\n[[unknown]]\nat = {}\nbytes = [0x{v:02X}", AREA + i)?;
                run = 1;
            }
            Some(v) => {
                write!(w, ", 0x{v:02X}")?;
                run += 1;
            }
            None => {}
        }
        if run > 0 && (u.is_none() || run == 64 || i + 1 == AREA_LEN) {
            writeln!(w, "]")?;
            run = 0;
        }
    }
    Ok(())
}
