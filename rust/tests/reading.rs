//! `speed` and `cl` aren't on a card, so a reader works them out (section 5 of
//! SPEC.md). The suite can't check this, because a card comes back byte for byte
//! with other numbers too. The file is only less clear then.
use ofp::{read, seal, write};

/// Write a file with these lines on a made-up card, and read it back.
fn there_and_back(formats: &str, lines: &str) -> String {
    let mut card = [1; 1024];
    card[2] = 0x12;
    seal(&mut card[..512]);
    let file = format!("ofp = \"0.1\"\nformats = \"{formats}\"\n[[profile]]\ntrcd = 38\ntrp = 38\ntras = 60\nvdd_mv = 1250\n{lines}");
    write(&file, &mut card).unwrap_or_else(|e| panic!("{e}\n{file}"));
    let mut text = String::new();
    read(&card, &mut text).unwrap();
    text
}
/// The number behind this key, if the file has it.
fn number(text: &str, key: &str) -> Option<u32> {
    text.lines().find_map(|line| line.strip_prefix(key)?.strip_prefix(" = ")?.parse().ok())
}

/// "A reader should take the multiple of 100 that gives the stored `tck_ps` as `speed`."
#[test]
fn speed_is_the_multiple_of_100_that_gives_the_tick() {
    for formats in ["xmp", "expo", "xmp+expo"] {
        for speed in (3200..=12800).step_by(100) {
            let text = there_and_back(formats, &format!("speed = {speed}\ncl = 38"));
            assert_eq!((number(&text, "speed"), number(&text, "tck_ps")), (Some(speed), None), "{formats}, speed {speed}\n{text}");
        }
    }
}

/// "... and the nearest allowed numbers of ticks." For `cl` these are the even
/// numbers from 20 to 98.
///
/// 37 ticks are as near to 36 as to 38. SPEC.md doesn't decide such a tie. We
/// take the lower number, as `ofp.py` does.
#[test]
fn cl_is_the_nearest_even_number() {
    let cl = |tck: u32, taa: u32| number(&there_and_back("xmp", &format!("speed = 6000\ncl = 38\ntck_ps = {tck}\ntaa_ps = {taa}")), "cl");
    for (taa, right) in [
        (38 * 300, 38),
        (37 * 300 + 120, 38), // 37.4 ticks
        (37 * 300 + 1, 38),
        (37 * 300, 36), // a tie
        (37 * 300 - 1, 36),
        (1, 20), // the lower end
        (20 * 300, 20),
        (21 * 300, 20), // a tie
        (21 * 300 + 1, 22),
        (97 * 300, 96), // a tie
        (97 * 300 + 1, 98),
        (98 * 300, 98), // the upper end
        (65535, 98),
    ] {
        assert_eq!(cl(300, taa), Some(right), "{taa} ps with a tick of 300 ps");
    }
    // The same around every half tick, against a search through all allowed numbers.
    for tck in [156, 333, 625] {
        for taa in (1..200).flat_map(|half| [half * tck / 2 - 1, half * tck / 2, half * tck / 2 + 1]) {
            let nearest = (20_u32..=98).step_by(2).min_by_key(|cl| (cl * tck).abs_diff(taa)); // the first one, at a tie
            assert_eq!(cl(tck, taa), nearest, "{taa} ps with a tick of {tck} ps");
        }
    }
}
