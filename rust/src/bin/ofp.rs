//! ofp write FILE CARD_IN CARD_OUT
//! ofp read CARD_IN FILE_OUT
use std::{env, fs, process::ExitCode};

fn run(a: &[String]) -> Result<(), String> {
    let load = |p: &String| fs::read(p).map_err(|e| format!("{p}: {e}"));
    let save = |p: &String, b: &[u8]| fs::write(p, b).map_err(|e| format!("{p}: {e}"));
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
            println!("{unknown} unexplained bytes");
            save(out, text.as_bytes())
        }
        _ => Err("ofp write FILE CARD_IN CARD_OUT\nofp read CARD_IN FILE_OUT".into()),
    }
}
fn main() -> ExitCode {
    let a: Vec<String> = env::args().skip(1).collect();
    match run(&a) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::from(2)
        }
    }
}
