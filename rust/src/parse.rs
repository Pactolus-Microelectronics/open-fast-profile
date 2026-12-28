//! From the text of an OFP file to its values (section 3 of SPEC.md).

use crate::blocks::{AREA, AREA_LEN, forbidden};
use crate::error::{Error, ErrorKind as K, no};
use crate::keys::{AMD, BOTH, FINE, File, INTEL, KEYS, NAME, SKIP, allowed, latency, xmp_only};

// There is no heap to put the list in, and only one value exists at a time.
#[allow(clippy::large_enum_variant)]
enum Value<'a> {
    Number(u32),
    Text(&'a str),
    Flag(bool),
    List([u32; 64], usize),
}
/// Decimal without leading zeros, or hexadecimal after `0x`.
fn number(s: &str) -> Option<u32> {
    match s.strip_prefix("0x") {
        Some(h) if h.bytes().all(|c| c.is_ascii_hexdigit()) => u32::from_str_radix(h, 16).ok(),
        None if s.bytes().all(|c| c.is_ascii_digit()) && (s.len() == 1 || !s.starts_with('0')) => s.parse().ok(),
        _ => None,
    }
}
/// The right side of a line. `None` if OFP doesn't have this form.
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

/// The table that the next line belongs to.
#[derive(Clone, Copy, PartialEq)]
enum At {
    Top,
    Profile(usize),
    Xmp,
    Expo,
    Unknown,
    Evidence,
}
/// An `[[unknown]]` that isn't finished yet, because `at` and `bytes` are two lines.
#[derive(Default)]
struct Loose {
    line: u32,
    at: Option<u32>,
    bytes: Option<([u32; 64], usize)>,
    /// The first one that is only allowed if the file writes profile 2 in EXPO. That is known at the end.
    needs_second: u32,
}
impl Loose {
    /// Put the bytes into the file when the table ends (section 3.5).
    fn store(&mut self, file: &mut File) -> Result<(), Error> {
        let line = core::mem::take(&mut self.line);
        if line == 0 {
            return Ok(());
        }
        let (Some(at), Some((b, n))) = (self.at.take(), self.bytes.take()) else { return no(line, K::Missing) };
        let expo = file.formats >> (AMD - 1) & 1 == 1; // `formats` stands above all tables
        for (i, v) in b.iter().take(n).enumerate() {
            let pos = (at as usize).checked_sub(AREA).map_or(AREA_LEN, |p| p + i);
            let (Some(u), Ok(v)) = (file.unknown.get_mut(pos), u8::try_from(*v)) else { return no(line, K::Value) };
            if forbidden(pos, v, expo, true) {
                return no(line, K::Forbidden);
            }
            if forbidden(pos, v, expo, false) && self.needs_second == 0 {
                self.needs_second = line;
            }
            *u = Some(v);
        }
        Ok(())
    }
}

/// Read the text line by line, and refuse what section 6 lists. What depends on the
/// card or on a format is checked later, when it is written.
pub(crate) fn parse(text: &str) -> Result<File, Error> {
    let mut file = File::new();
    let (mut at, mut started, mut formats) = (At::Top, false, false);
    let (mut xmp, mut expo, mut proof, mut proof_keys) = (false, false, 0_u32, 0_u8);
    let mut loose = Loose::default();
    let mut line = 0_u32;
    for raw in text.lines() {
        line = line.saturating_add(1);
        // Also in a comment: a carriage return there could hide on a screen what the line says.
        if raw.bytes().any(|c| c.is_ascii_control() && c != b'\t') {
            return no(line, K::Form);
        }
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
    if loose.needs_second != 0 && !file.writes(AMD, 1) {
        return no(loose.needs_second, K::Forbidden);
    }
    Ok(file)
}
