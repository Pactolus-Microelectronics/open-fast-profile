//! ofp write FILE CARD_IN CARD_OUT
//! ofp read CARD_IN FILE_OUT
use std::ffi::OsString;
use std::io::Write;
use std::{env, fs, path::Path, process::ExitCode};

/// Is it the same file, also under another name or behind a link? A file that isn't there is no other file.
fn same_file(one: &OsString, other: &OsString) -> bool {
    #[cfg(unix)]
    let id = |p: &OsString| fs::metadata(p).map(|m| (std::os::unix::fs::MetadataExt::dev(&m), std::os::unix::fs::MetadataExt::ino(&m)));
    #[cfg(not(unix))]
    let id = |p: &OsString| fs::canonicalize(p);
    matches!((id(one), id(other)), (Ok(a), Ok(b)) if a == b) || locked_together(one, other)
}

/// On Windows, std can't tell the number of a file, so a hard link looks like another file. But Windows knows:
/// while we hold `one` and let nobody write to it, `other` can't be opened for writing if it is the same file.
#[cfg(windows)]
fn locked_together(one: &OsString, other: &OsString) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 1;
    let writable = || fs::OpenOptions::new().write(true).open(other).is_ok(); // this changes nothing in the file
    if !writable() {
        return false; // nothing is there, or nobody may write to it: then we can't destroy it either
    }
    let held = fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(one);
    held.is_ok() && !writable()
}
#[cfg(not(windows))]
fn locked_together(_: &OsString, _: &OsString) -> bool {
    false
}

fn run(a: &[OsString]) -> Result<(), String> {
    let load = |p: &OsString| fs::read(p).map_err(|e| format!("{}: {e}", Path::new(p).display()));
    let save = |p: &OsString, b: &[u8]| fs::write(p, b).map_err(|e| format!("{}: {e}", Path::new(p).display()));
    let no = |e: ofp::Error| format!("refused: {e}");
    match a {
        [_, inputs @ .., out] if inputs.iter().any(|p| same_file(p, out)) => {
            Err(format!("refused: {} is also an input, and it could be the only copy. Choose another name for the output", Path::new(out).display()))
        }
        [w, file, card, out] if w == "write" => {
            let text = String::from_utf8(load(file)?).map_err(|_| "refused: not UTF-8")?;
            let mut card = load(card)?;
            ofp::write(&text, &mut card).map_err(no)?;
            save(out, &card)
        }
        [r, card, out] if r == "read" => {
            let mut text = String::new();
            let card = load(card)?;
            let unknown = ofp::read(&card, &mut text).map_err(no)?;
            save(out, text.as_bytes())?;
            if ofp::has_user_profile_behind(&card) {
                let _ = writeln!(std::io::stderr(), "bytes 960 to 1023 of this card hold an XMP user profile. The file doesn't show it");
            }
            // The file is what counts. It's fine if nobody reads this line.
            let _ = writeln!(std::io::stdout(), "{unknown} unexplained bytes");
            Ok(())
        }
        _ => Err("ofp write FILE CARD_IN CARD_OUT\nofp read CARD_IN FILE_OUT".into()),
    }
}
fn main() -> ExitCode {
    let a: Vec<OsString> = env::args_os().skip(1).collect();
    match run(&a) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            let _ = writeln!(std::io::stderr(), "{e}");
            ExitCode::from(2)
        }
    }
}
