//! Runs every case of the conformance suite in `../suite/` inside this process,
//! with the same meaning as `suite/run.py`. It is stricter in three points: a
//! panic isn't a refusal, a refusal must leave the card and the text untouched,
//! and lost cases are noticed. Together with `program.rs`, which tests the
//! commands and exit codes, it covers section 9 of SPEC.md.
//!
//! The suite is part of the repository, not of the published crate.
use ofp::{AREA, AREA_LEN, read, write};
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};

/// The suite had this many cases when this test was written. More is fine, but
/// fewer means that a file got lost. Please raise a number when you add a case.
const WRITE: usize = 108; // 54 files, each on card-a and on card-b
const REFUSE: usize = 178;
const READ: usize = 25;
const READ_REFUSE: usize = 22;

const PROFILES: std::ops::Range<usize> = AREA..AREA + AREA_LEN;

/// Counts the cases of one group and remembers the names of those that failed.
#[derive(Default)]
struct Group {
    count: usize,
    failed: Vec<String>,
}
impl Group {
    /// One case. A panic counts as a failure, so that it can't hide the cases after it.
    fn case(&mut self, name: String, test: impl FnOnce() -> Result<(), String>) {
        self.count += 1;
        let result = catch_unwind(AssertUnwindSafe(test)).unwrap_or_else(|_| Err("panicked".into()));
        if let Err(why) = result {
            self.failed.push(format!("{name}: {why}"));
        }
    }
    fn finish(self, at_least: usize) {
        assert!(self.failed.is_empty(), "{} of {} cases failed:\n{}", self.failed.len(), self.count, self.failed.join("\n"));
        assert!(self.count >= at_least, "only {} cases found, there must be at least {at_least}", self.count);
        println!("{} cases passed", self.count);
    }
}

fn suite() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../suite")
}
/// The files of one folder with this ending, in order.
fn files(folder: &str, ending: &str) -> Vec<PathBuf> {
    let folder = suite().join(folder);
    let entries = fs::read_dir(&folder).unwrap_or_else(|e| panic!("{}: {e}", folder.display()));
    let mut files: Vec<PathBuf> = entries.map(|e| e.unwrap().path()).filter(|p| name(p).ends_with(ending)).collect();
    files.sort();
    files
}
fn name(path: &Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}
/// A hex file holds one block of bytes after each comment line.
fn blocks(path: &Path) -> Result<Vec<Vec<u8>>, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut blocks = vec![String::new()];
    for line in text.lines() {
        if line.starts_with('#') {
            blocks.push(String::new());
        } else {
            blocks.last_mut().unwrap().extend(line.split_whitespace());
        }
    }
    blocks.iter().filter(|b| !b.is_empty()).map(|b| hex(b).ok_or(format!("{} isn't a hex file", path.display()))).collect()
}
fn hex(digits: &str) -> Option<Vec<u8>> {
    digits.as_bytes().chunks(2).map(|two| u8::from_str_radix(std::str::from_utf8(two).ok().filter(|t| t.len() == 2)?, 16).ok()).collect()
}
/// A file that holds one card. Its length isn't always right, because a tool must
/// refuse such a card.
fn card(path: &Path) -> Result<Vec<u8>, String> {
    match <[Vec<u8>; 1]>::try_from(blocks(path)?) {
        Ok([card]) => Ok(card),
        Err(_) => Err(format!("{} doesn't hold one card", path.display())),
    }
}
/// The bytes that differ, for a message that a person can use.
fn same(got: &[u8], want: &[u8]) -> Result<(), String> {
    let wrong: Vec<usize> = (0..want.len()).filter(|&i| got.get(i) != want.get(i)).collect();
    if wrong.is_empty() && got.len() == want.len() { Ok(()) } else { Err(format!("wrong bytes at {wrong:?}")) }
}

#[test]
fn write_cases() {
    let mut group = Group::default();
    for file in files("write", ".toml") {
        for (letter, which) in [("a", 0), ("b", 1)] {
            group.case(format!("write/{} on card-{letter}", name(&file)), || {
                let text = fs::read_to_string(&file).map_err(|e| e.to_string())?;
                let areas = blocks(&file.with_file_name(name(&file).replace(".ofp.toml", ".hex")))?;
                if areas.len() != 2 || areas.iter().any(|a| a.len() != AREA_LEN) {
                    return Err("the hex file must hold 320 bytes for card-a and 320 for card-b".into());
                }
                let mut got = card(&suite().join(format!("card-{letter}.hex")))?;
                let mut want = got.clone();
                want[PROFILES].copy_from_slice(&areas[which]);
                write(&text, &mut got).map_err(|e| format!("refused: {e}"))?;
                same(&got, &want)
            });
        }
    }
    group.finish(WRITE);
}

#[test]
fn refuse_cases() {
    let mut group = Group::default();
    for file in files("refuse", ".toml") {
        group.case(format!("refuse/{}", name(&file)), || {
            // Bytes that aren't zero, because `write` begins with an area of zeros.
            let mut before = card(&suite().join("card-a.hex"))?;
            before[PROFILES].fill(0xAA);
            let mut after = before.clone();
            // Text that isn't UTF-8 never reaches the crate. That is a refusal too.
            if String::from_utf8(fs::read(&file).map_err(|e| e.to_string())?).is_ok_and(|text| write(&text, &mut after).is_ok()) {
                return Err("wasn't refused".into());
            }
            same(&after, &before).map_err(|e| format!("refused, but the card has {e}"))
        });
    }
    group.finish(REFUSE);
}

/// The text is free, but written back it must give the same card.
#[test]
fn read_cases() {
    let mut group = Group::default();
    for file in files("read", ".hex").iter().filter(|f| !name(f).starts_with("refuse")) {
        group.case(format!("read/{}", name(file)), || {
            let original = card(file)?;
            let mut text = String::new();
            read(&original, &mut text).map_err(|e| format!("refused: {e}"))?;
            let mut again = original.clone();
            again[PROFILES].fill(0);
            write(&text, &mut again).map_err(|e| format!("its own text was refused: {e}\n{text}"))?;
            same(&again, &original)
        });
    }
    group.finish(READ);
}

#[test]
fn read_refuse_cases() {
    let mut group = Group::default();
    for file in files("read", ".hex").iter().filter(|f| name(f).starts_with("refuse")) {
        group.case(format!("read/{}", name(file)), || {
            let mut text = String::new();
            match read(&card(file)?, &mut text) {
                Ok(_) => Err("wasn't refused".into()),
                Err(_) if !text.is_empty() => Err("refused, but there is a text".into()),
                Err(_) => Ok(()),
            }
        });
    }
    group.finish(READ_REFUSE);
}
