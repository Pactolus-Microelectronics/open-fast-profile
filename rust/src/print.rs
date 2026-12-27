//! From the values of a file to its text (section 3 of SPEC.md).

use crate::blocks::{AREA, AREA_LEN};
use crate::keys::{FINE, File, KEYS, SKIP};
use core::fmt::{self, Write};

/// Print only what the file has. Values that the rules give aren't in it.
pub(crate) fn print(file: &File, w: &mut dyn Write) -> fmt::Result {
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
