//! Section 5 of SPEC.md: a reader *should* use `[[unknown]]` only for bytes that no key describes.
//! The suite can't demand a "should". A reader that misunderstands a byte still passes it, because the
//! byte comes back through `[[unknown]]`. For this crate we demand it: a card that was made from keys
//! alone is read without a single unknown byte.
use std::fs;
use std::path::Path;

fn hex(path: &Path) -> Vec<u8> {
    let text = fs::read_to_string(path).unwrap();
    text.lines().filter(|l| !l.starts_with('#')).flat_map(str::split_whitespace).map(|h| u8::from_str_radix(h, 16).unwrap()).collect()
}

#[test]
fn a_card_made_from_keys_needs_no_unknown_bytes() {
    let suite = Path::new(env!("CARGO_MANIFEST_DIR")).join("../suite");
    let mut seen = 0;
    for file in fs::read_dir(suite.join("write")).unwrap().map(|e| e.unwrap().path()) {
        if file.extension().is_none_or(|e| e != "toml") {
            continue;
        }
        let text = fs::read_to_string(&file).unwrap();
        if text.contains("[[unknown]]") {
            continue;
        }
        for base in ["card-a.hex", "card-b.hex"] {
            let mut card = hex(&suite.join(base));
            ofp::write(&text, &mut card).unwrap();
            let mut back = String::new();
            assert_eq!(ofp::read(&card, &mut back), Ok(0), "{} on {base}:\n{back}", file.display());
            assert!(!back.contains("[[unknown]]"), "{} on {base}:\n{back}", file.display());
            seen += 1;
        }
    }
    assert!(seen > 50, "only {seen} cards");
}

/// `read` returns how many bytes it had to put into `[[unknown]]`.
#[test]
fn read_counts_the_unknown_bytes() {
    let mut card = hex(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../suite/read/02-two-profiles-from-a-retail-box.hex"));
    let mut text = String::new();
    assert_eq!(ofp::read(&card, &mut text), Ok(0), "{text}");
    card[950..953].copy_from_slice(&[1, 2, 3]); // no key describes these bytes of the EXPO block
    ofp::seal(&mut card[832..960]);
    text.clear();
    assert_eq!(ofp::read(&card, &mut text), Ok(3), "{text}");
}

/// `write` also says where each byte comes from. Here the checksums, which the crate calculates, and
/// `cl_list`, of which only the byte with a set bit comes from the file.
#[test]
fn write_names_the_origin_of_checksums_and_latencies() {
    use ofp::Origin::{Checksum, Empty, File, Rule};
    let suite = Path::new(env!("CARGO_MANIFEST_DIR")).join("../suite");
    let text = fs::read_to_string(suite.join("write/01-smallest.ofp.toml")).unwrap(); // one profile, cl = 32
    let from = ofp::write(&text, &mut hex(&suite.join("card-a.hex"))).unwrap();
    for (at, origin) in [
        (701, Rule), (702, Checksum), (703, Checksum),
        (766, Checksum), (767, Checksum), (768, Empty),
        (830, Empty), (831, Empty), // profile 2 isn't used, so its checksum of 0 is nobody's work
        (957, Empty), (958, Checksum), (959, Checksum),
        (711, File), (712, Empty), (715, Empty), // the five bytes of cl_list
    ] {
        assert_eq!(from[at - 640], origin, "byte {at}");
    }
}
