//! Is the file that a reader writes a good one (section 5 of SPEC.md)? The suite
//! can't check this, because a card comes back byte for byte with a bad file too:
//! one with odd numbers, or with everything in `[[unknown]]`.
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

/// The same for `trcd`, `trp` and `tras`, where 1 to 999 are allowed. Ties are
/// left out here: SPEC.md doesn't decide them, and `ofp.py` takes another number.
#[test]
fn the_other_ticks_are_the_nearest_numbers() {
    for (exact, ticks) in [(1, 1), (11399, 38), (11400, 38), (11401, 38), (11549, 38), (11551, 39), (11699, 39)] {
        for key in ["trcd", "trp", "tras"] {
            let text = there_and_back("xmp", &format!("speed = 6000\ncl = 38\ntck_ps = 300\ntrc_ps = 9\n{key}_ps = {exact}"));
            assert_eq!(number(&text, key), Some(ticks), "{key}: {exact} ps with a tick of 300 ps\n{text}");
        }
    }
}

/// Each format stores its own tick, so each one gets its own `speed` and ticks if
/// they aren't the same. No exact value is needed then.
#[test]
fn each_format_has_its_own_speed_and_ticks() {
    let expo = |lines: &str| {
        let text = there_and_back("xmp+expo", &format!("speed = 6400\ncl = 38\n[profile.expo]\n{lines}"));
        assert_eq!(number(&text, "speed"), Some(6400), "XMP comes first\n{text}");
        text.split_once("[profile.expo]\n").map_or(String::new(), |(_, lines)| lines.into())
    };
    for speed in (3200..=12800).step_by(100) {
        let line = format!("speed = {speed}\n");
        assert_eq!(expo(&line), if speed == 6400 { "" } else { &line });
    }
    let ticks = "cl = 36\ntrcd = 40\ntrp = 41\ntras = 59\n";
    assert_eq!(expo(ticks), ticks);
    // 12,000 ps are 38.46 ticks of 312 ps, but 12,400 ps are 39.74.
    assert_eq!(expo("trcd_ps = 12000\n"), "trcd_ps = 12000\n");
    assert_eq!(expo("trcd_ps = 12400\n"), "trcd = 40\ntrcd_ps = 12400\n");
}

/// "`fine` is true for a format if that leaves fewer unknown bytes." On this card of the suite only two of
/// XMP's 24 finer bytes aren't 0. With `fine = true`, the zeros would need an `[[unknown]]` too.
#[test]
fn fine_is_what_leaves_fewer_unknown_bytes() {
    let suite = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../suite/read/20-strange-but-healthy.hex");
    let digits: String = std::fs::read_to_string(suite).unwrap().lines().filter(|l| !l.starts_with('#')).flat_map(str::split_whitespace).collect();
    let card: Vec<u8> = (0..digits.len() / 2).map(|i| u8::from_str_radix(&digits[2 * i..2 * i + 2], 16).unwrap()).collect();
    let mut text = String::new();
    read(&card, &mut text).unwrap();
    assert!(!text.contains("fine"), "XMP has false and EXPO has true, as the rules say\n{text}");
    let finer: Vec<&str> = text.split("[[unknown]]").skip(1).filter(|u| number(u, "at").is_some_and(|at| (735..759).contains(&at))).collect();
    assert_eq!(finer, ["\nat = 743\nbytes = [0x5C, 0x9D]\n\n"], "{text}");
}

/// "It should use `[[unknown]]` only for bytes that no key describes." Here every
/// key has a value that no rule gives, so every line must come back.
#[test]
fn every_key_is_used() {
    let shared = "name = \"A name\"\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250\nvddq_mv = 1300\nvpp_mv = 1850\n\
        vmc_mv = 1200\ntck_ps = 331\ntaa_ps = 12601\ntrcd_ps = 12602\ntrp_ps = 12603\ntras_ps = 25804\ntrc_ps = 38405\ntwr_ps = 30006\n\
        trfc1_ns = 307\ntrfc2_ns = 168\ntrfcsb_ns = 139\ntrrd_l_ps = 5010\ntccd_l_ps = 5011\ntccd_l_wr_ps = 20012\ntccd_l_wr2_ps = 10013\n\
        tfaw_ps = 13314\ntccd_l_wtr_ps = 10015\ntccd_s_wtr_ps = 2516\ntrtp_ps = 7517\ncommand_rate = 1\nboost = 18\ncl_list = [36, 38, 40]\n";
    let file = format!("ofp = \"0.1\"\n[[profile]]\n{shared}[profile.xmp]\nfine = true\n[xmp]\npmic = [0x12, 0x34]\npad = 0\n[expo]\nrevision = \"1.1\"\n");
    let mut card = [1; 1024];
    card[2] = 0x12;
    seal(&mut card[..512]);
    write(&file, &mut card).unwrap();
    let mut text = String::new();
    assert_eq!(read(&card, &mut text), Ok(0), "{text}");
    let lines = |text: &str| text.lines().filter(|l| !l.is_empty()).map(String::from).collect::<Vec<_>>();
    assert_eq!(lines(&text), lines(&file));
}
