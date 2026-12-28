//! One open file, both formats: does it give the bytes of a real module?
//! Case 02 of the suite holds the 320 bytes of a retail TEAMGROUP DDR5-6000 kit.
use ofp::*;
const BOX: &str = include_str!("../../suite/write/02-two-profiles-from-a-retail-box.ofp.toml");

/// The hex blocks of a suite file.
fn hex(text: &str) -> Vec<Vec<u8>> {
    let mut blocks = vec![vec![]];
    for line in text.lines() {
        if line.starts_with('#') {
            blocks.push(vec![]);
        } else {
            blocks.last_mut().unwrap().extend(line.split_whitespace().map(|h| u8::from_str_radix(h, 16).unwrap()));
        }
    }
    blocks.into_iter().filter(|b| !b.is_empty()).collect()
}
/// The test card with the factory's 320 bytes.
fn factory() -> Vec<u8> {
    let mut b = hex(include_str!("../../suite/card-a.hex")).remove(0);
    b[AREA..AREA + AREA_LEN].copy_from_slice(&hex(include_str!("../../suite/write/02-two-profiles-from-a-retail-box.hex"))[0]);
    b
}
fn wiped() -> Vec<u8> {
    let mut b = factory();
    b[AREA..AREA + AREA_LEN].fill(0xAA);
    b
}
fn refused(text: &str) -> ErrorKind {
    let (mut b, before) = (wiped(), wiped());
    let e = write(text, &mut b).expect_err(text);
    assert_eq!(b, before, "a refused file must change nothing");
    e.kind
}

#[test]
fn the_box_gives_the_factory_bytes() {
    let mut b = wiped();
    let from = write(BOX, &mut b).unwrap();
    assert_eq!(b, factory());
    let n = |o| from.iter().filter(|&&x| x == o).count();
    use Origin::*;
    assert_eq!([File, Card, Rule, Marker, Unknown, Checksum, Empty].map(n), [92, 62, 29, 8, 3, 8, 118]);
    for (at, origin) in [
        (640, Marker),   // the letters of XMP
        (645, Card),     // pmic
        (647, Unknown),  // header positions 7 to 9
        (654, File),     // the name
        (686, Rule),     // the third name
        (702, Checksum),
        (704, Rule),     // vpp_mv, not in the file
        (705, File),     // vdd_mv
        (721, File),     // trp_ps, from ticks
        (725, File),     // trc_ps, a sum
        (727, Card),     // twr_ps
        (735, Empty),    // no finer timings in XMP ...
        (866, Card),     // ... but in EXPO
        (874, Rule),     // tfaw_ps
        (957, Empty),
    ] {
        assert_eq!(from[at - AREA], origin, "byte {at}");
    }
}
/// With `fine`, XMP holds eight numbers and eight copied bytes, all of them from
/// the card. Only `tfaw_ps` is worked out by a rule.
#[test]
fn finer_timings_come_from_the_card() {
    let from = write(&BOX.replacen("cl = 38", "cl = 38\nfine = true", 1), &mut wiped()).unwrap();
    for at in 735..=758 {
        assert_eq!(from[at - AREA], if at == 756 || at == 757 { Origin::Rule } else { Origin::Card }, "byte {at}");
    }
}
/// `pmic` (bytes 645 and 646) and `revision` (byte 836) can stand in the file or not.
#[test]
fn a_value_in_the_file_comes_from_the_file() {
    let origins = |text: &str| write(text, &mut wiped()).map(|from| [645, 646, 836].map(|at| from[at - AREA]));
    assert_eq!(origins(BOX), Ok([Origin::Card, Origin::Card, Origin::Marker]));
    assert_eq!(origins(&format!("{BOX}\n[xmp]\npmic = [1, 2]\n[expo]\nrevision = \"1.1\"")), Ok([Origin::File; 3]));
}
#[test]
fn a_real_card_becomes_the_box() {
    let mut text = String::new();
    assert_eq!(read(&factory(), &mut text), Ok(0));
    assert_eq!(text, BOX.lines().filter(|l| !l.starts_with('#')).map(|l| format!("{l}\n")).collect::<String>());
}
#[test]
fn refuses_bad_files() {
    use ErrorKind::*;
    let swap = |a: &str, b: &str| refused(&BOX.replacen(a, b, 1));
    for (a, b, e) in [
        ("0.1", "0.2", Version),
        ("ofp = \"0.1\"", "", Version),
        ("speed = 6000", "", Missing),
        ("speed = 6000", "speed = 100", Value),
        ("speed = 6000", "speed = 6000\nspeed = 6000", Twice),
        ("speed = 6000", "sped = 6000", Name),
        ("speed = 6000", "speed 6000", Form),
        ("speed = 6000", "speed = 06000", Form),
        ("speed = 6000", "speed = 6000.0", Form),
        ("cl = 38", "cl = 37", Value),
        ("vdd_mv = 1250", "vdd_mv = 1230", Value),
        ("vdd_mv = 1250", "vdd_mv = 1550", Value),
        ("tras = 78", "tras = 900", Value),
        ("tras = 78", "fine = 1\ntras = 78", Value),
        ("TG-6000-38-38-78", "SEVENTEEN-LETTERS", Value),
        ("TG-6000", "TG\\6000", Form),
        ("[[profile]]", "[profile]", Name),
        ("[[profile]]", "[profile.xmp]\n[[profile]]", Profiles),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[profile.expo]\nboost = 1", Name),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[profile.expo]\n[profile.expo]", Twice),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[[unknown]]\nat = 702\nbytes = [1]", Forbidden),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[[unknown]]\nat = 959\nbytes = [1, 2]", Forbidden),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[[unknown]]\nat = 705\nbytes = [0x2C]", Forbidden),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[[unknown]]\nat = 957\nbytes = [256]", Value),
        ("vdd_mv = 1250", "vdd_mv = 1250\nskip = true", Name),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[[unknown]]\nat = 647", Missing),
        ("vdd_mv = 1250", "vdd_mv = 1250\n[evidence]\nby = \"me\"", Missing),
    ] {
        assert_eq!(swap(a, b), e, "{a} -> {b}");
    }
    assert_eq!(refused(&format!("{BOX}\n[[profile]]")), Profiles);
    assert_eq!(refused("ofp = \"0.1\""), Profiles);
    assert_eq!(refused(""), Version);
}
#[test]
fn refuses_bad_cards() {
    for spoil in [2, 40, 510] {
        let mut b = wiped();
        b[spoil] ^= 1;
        assert_eq!(write(BOX, &mut b), Err(Error { line: 0, kind: ErrorKind::Card }));
    }
    assert!(write(BOX, &mut [0; 1000]).is_err());
    let mut b = factory();
    b[850] ^= 1;
    assert!(read(&b, &mut String::new()).is_err());
}
/// Damaged text must never cause a panic, and a card that is written must
/// survive the way into a file and back.
#[test]
fn random_files() {
    let mut seed = 1_u64;
    let mut dice = |n: usize| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) as usize % n
    };
    let lines = [
        "fine = true", "fine = false", "taa_ps = 9458", "tfaw_ps = 11111", "boost = 17", "command_rate = 0", "cl_list = [36, 38, 0x28]", "vmc_mv = 1250", "vpp_mv = 1850",
        "[profile.xmp]", "[profile.expo]", "[xmp]", "pad = 0", "pmic = [1, 2]", "[expo]", "revision = \"1.1\"", "[[unknown]]", "at = 0x347", "at = 647", "bytes = [1, 2, 3]",
        "[evidence]", "kind = \"card\"", "formats = \"expo\"", "trfc1_ns = 410", "trcd_ps = 12000", "tck_ps = 334", "speed = 7200", "vddq_mv = 1400", "skip = true", "[[profile]]", "\"", "[", "= 3",
    ];
    let mut written = 0;
    for _ in 0..60_000 {
        let mut text: Vec<&str> = BOX.lines().collect();
        for _ in 0..dice(4) {
            text.insert(dice(text.len() + 1), lines[dice(lines.len())]);
        }
        if dice(8) == 0 {
            text.remove(dice(text.len()));
        }
        let mut b = wiped();
        if write(&text.join("\n"), &mut b).is_ok() {
            written += 1;
            assert_eq!(check(&b), 15);
            let (mut file, mut again) = (String::new(), wiped());
            read(&b, &mut file).unwrap();
            write(&file, &mut again).unwrap_or_else(|e| panic!("{e:?}\n{file}"));
            assert_eq!(again, b, "\n{}\n---\n{file}", text.join("\n"));
        }
    }
    println!("{written} of 60000 files were right");
    assert!(written > 5_000);
}
#[test]
fn the_checksum_is_the_known_one() {
    assert_eq!(crc16(b"123456789"), 0x31C3);
}
