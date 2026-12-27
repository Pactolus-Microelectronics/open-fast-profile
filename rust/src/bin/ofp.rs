//! ofp write FILE CARD_IN CARD_OUT
//! ofp read CARD_IN FILE_OUT
use std::ffi::OsString;
use std::io::Write;
use std::{env, fs, path::Path, process::ExitCode};

fn run(a: &[OsString]) -> Result<(), String> {
    let load = |p: &OsString| fs::read(p).map_err(|e| format!("{}: {e}", Path::new(p).display()));
    let save = |p: &OsString, b: &[u8]| fs::write(p, b).map_err(|e| format!("{}: {e}", Path::new(p).display()));
    let no = |e: ofp::Error| format!("refused: {e}");
    match a {
        [w, file, card, out] if w == "write" => {
            let text = String::from_utf8(load(file)?).map_err(|_| "refused: not UTF-8")?;
            let mut card = load(card)?;
            ofp::write(&text, &mut card).map_err(no)?;
            save(out, &card)
        }
        [r, card, out] if r == "read" => {
            let mut text = String::new();
            let unknown = ofp::read(&load(card)?, &mut text).map_err(no)?;
            save(out, text.as_bytes())?;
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
