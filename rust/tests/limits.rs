//! Every limit of SPEC.md, on both of its sides. The voltages matter most: a
//! wrong limit here can send too much voltage into a memory chip.
use ofp::{ErrorKind, crc16, read, seal, write};

/// Every key of a profile (section 3.2): a value that is fine, the lowest and
/// the highest one, and the step between two allowed values.
const KEYS: [(&str, u32, u32, u32, u32); 30] = [
    ("speed", 6000, 3200, 12800, 1),
    ("cl", 38, 20, 98, 2),
    ("trcd", 38, 1, 999, 1),
    ("trp", 38, 1, 999, 1),
    ("tras", 78, 1, 999, 1),
    ("vdd_mv", 1250, 1000, 1500, 50),
    ("vddq_mv", 1250, 1000, 1500, 50),
    ("vpp_mv", 1800, 1500, 2100, 50),
    ("vmc_mv", 1100, 1000, 1500, 50),
    ("tck_ps", 333, 1, 65535, 1),
    ("taa_ps", 12654, 1, 65535, 1),
    ("trcd_ps", 12654, 1, 65535, 1),
    ("trp_ps", 12654, 1, 65535, 1),
    ("tras_ps", 25974, 1, 65535, 1),
    ("trc_ps", 38628, 1, 65535, 1),
    ("twr_ps", 30000, 1, 65535, 1),
    ("trfc1_ns", 295, 1, 65535, 1),
    ("trfc2_ns", 160, 1, 65535, 1),
    ("trfcsb_ns", 130, 1, 65535, 1),
    ("trrd_l_ps", 5000, 1, 65535, 1),
    ("tccd_l_ps", 5000, 1, 65535, 1),
    ("tccd_l_wr_ps", 20000, 1, 65535, 1),
    ("tccd_l_wr2_ps", 10000, 1, 65535, 1),
    ("tfaw_ps", 13333, 1, 65535, 1),
    ("tccd_l_wtr_ps", 10000, 1, 65535, 1),
    ("tccd_s_wtr_ps", 2500, 1, 65535, 1),
    ("trtp_ps", 7500, 1, 65535, 1),
    ("command_rate", 2, 0, 3, 1),
    ("boost", 0, 0, 255, 1),
    ("cl_list", 38, 20, 98, 2),
];
/// The keys that `[profile.expo]` doesn't take.
const XMP_ONLY: [&str; 4] = ["vmc_mv", "command_rate", "boost", "cl_list"];

fn base() -> [u8; 1024] {
    let mut card = [1; 1024];
    card[2] = 0x12;
    seal(&mut card[..512]);
    card
}
fn result(file: &str) -> Result<(), ErrorKind> {
    write(file, &mut base()).map(|_| ()).map_err(|e| e.kind)
}
fn line(key: &str, value: u32) -> String {
    if key == "cl_list" { format!("cl_list = [38, {value}]\n") } else { format!("{key} = {value}\n") }
}
/// A file with every key, so that no value comes from a rule. One key is left out.
fn profile_without(left_out: &str) -> String {
    let lines: String = KEYS.iter().filter(|k| k.0 != left_out).map(|k| line(k.0, k.1)).collect();
    format!("ofp = \"0.1\"\n[[profile]]\nfine = true\n{lines}")
}

#[test]
fn every_key_has_its_limits() {
    assert_eq!(result(&profile_without("")), Ok(()));
    for (key, _, low, high, step) in KEYS {
        let base = profile_without(key);
        let in_both = |value| result(&format!("{base}{}", line(key, value)));
        for value in [low, low + step, high - step, high] {
            assert_eq!(in_both(value), Ok(()), "{key} = {value} is allowed");
        }
        let mut wrong = vec![high + 1, high + step, 65536, 65536 + low, u32::MAX];
        wrong.extend(low.checked_sub(1));
        wrong.extend(low.checked_sub(step));
        if step > 1 {
            wrong.extend([low + 1, high - 1]);
        }
        for value in wrong {
            assert_eq!(in_both(value), Err(ErrorKind::Value), "{key} = {value} isn't allowed");
            // The limits are the same in the table of one format.
            for table in ["xmp", "expo"] {
                let right = if table == "expo" && XMP_ONLY.contains(&key) { ErrorKind::Name } else { ErrorKind::Value };
                let file = format!("{}[profile.{table}]\n{}", profile_without(""), line(key, value));
                assert_eq!(result(&file), Err(right), "{key} = {value} in [profile.{table}]");
            }
        }
    }
}

/// Section 3.5, byte by byte: every place on the card, for every way to choose formats, profiles and `skip`.
/// The lists are written out here and not taken from the crate.
#[test]
fn an_unknown_must_not_touch_the_bytes_of_section_3_5() {
    let always = [
        702, 703, 766, 767, 830, 831, 958, 959, // checksums
        704, 705, 706, 708, 768, 769, 770, 772, 842, 843, 844, 882, 883, 884, // voltages
        709, 710, 773, 774, 846, 847, 886, 887, // clocks
        640, 641, 642, 832, 833, 834, 835, // letters
    ];
    let mut files = 0;
    for formats in ["xmp", "expo", "xmp+expo"] {
        // One bit for each `skip`: profile 1 in XMP and EXPO, profile 2 in XMP and EXPO.
        for (two, skip) in [(false, 0)].into_iter().chain((0..16).map(|skip| (true, skip))) {
            let skipped = |n: u32, f: u32| skip >> (2 * n + f) & 1 == 1;
            let written = |n: u32, format: &str| formats.contains(format) && (n == 0 || two) && !skipped(n, u32::from(format == "expo"));
            if formats.split('+').any(|f| !written(0, f) && !written(1, f)) {
                continue; // refused for another reason
            }
            let tables = |n| format!("[profile.xmp]\nskip = {}\n[profile.expo]\nskip = {}\n", skipped(n, 0), skipped(n, 1));
            let first = profile_without("").replacen('\n', &format!("\nformats = \"{formats}\"\n"), 1) + &tables(0);
            let second = if two { profile_without("").replacen("ofp = \"0.1\"\n", "", 1) + &tables(1) } else { String::new() };
            let free = |at: u32, value: u8| {
                (640..960).contains(&at)
                    && !always.contains(&at)
                    && (at < 832 || formats.contains("expo"))
                    && (![896, 897, 898, 900].contains(&at) || written(1, "expo"))
                    && !(at == 643 && value & 4 != 0)
            };
            for at in 0..=1100 {
                for bytes in [&[0xFB][..], &[4], &[0, 0x44]] {
                    let unknown = format!("[[unknown]]\nat = {at}\nbytes = {bytes:?}\n");
                    let right = bytes.iter().zip(at..).all(|(&value, at)| free(at, value));
                    // Behind the second profile and in front of it, where a tool can't know yet that there is one.
                    for file in [format!("{first}{second}{unknown}"), format!("{first}{unknown}{second}")] {
                        let result = result(&file);
                        assert_eq!(result.is_ok(), right, "{bytes:?} at {at}: {result:?}\n{file}");
                        assert!(right || matches!(result, Err(ErrorKind::Forbidden | ErrorKind::Value)), "{bytes:?} at {at}: {result:?}");
                        files += 1;
                    }
                }
            }
        }
    }
    println!("{files} files");
    let result = |at: u32, bytes: &str| result(&format!("{}[[unknown]]\nat = {at}\nbytes = [{bytes}]", profile_without("")));
    assert_eq!(result(u32::MAX, "1"), Err(ErrorKind::Value));
    assert_eq!((result(890, "255"), result(890, "256")), (Ok(()), Err(ErrorKind::Value)));
    // Each `[[unknown]]` must follow the rule by itself, also if a later one writes the same byte again.
    assert_eq!(result(643, "5]\n[[unknown]]\nat = 643\nbytes = [1"), Err(ErrorKind::Forbidden));
}

/// Section 6: the same key twice in one table, or a table twice that may appear once.
#[test]
fn nothing_may_be_there_twice() {
    let file = profile_without("")
        + "name = \"A\"\n[profile.xmp]\nskip = false\n[profile.expo]\nskip = false\n[xmp]\npmic = [1, 2]\npad = 0\n[expo]\nrevision = \"1.1\"\n\
           [evidence]\nkind = \"card\"\nby = \"a\"\ndate = \"b\"\nsource = \"c\"\nnote = \"d\"\n[[unknown]]\nat = 890\nbytes = [1]\n";
    let file = file.replacen('\n', "\nformats = \"xmp+expo\"\n", 1);
    assert_eq!(result(&file), Ok(()));
    for line in file.lines().filter(|l| !l.starts_with('[')) {
        assert_eq!(result(&file.replacen(line, &format!("{line}\n{line}"), 1)), Err(ErrorKind::Twice), "{line}");
    }
    for table in ["[profile.xmp]", "[profile.expo]", "[xmp]", "[expo]", "[evidence]"] {
        assert_eq!(result(&format!("{file}{table}\n")), Err(ErrorKind::Twice), "{table}");
    }
}

/// Section 3.5, the finished card: every value of bytes 894 and 895, with nothing in 896 to 957 and with something there.
#[test]
fn expo_is_never_another_xmp_profile_too() {
    let file = |[a, b]: [u8; 2], last: u8| {
        format!("{}[[unknown]]\nat = 894\nbytes = [{a}, {b}]\n[[unknown]]\nat = 957\nbytes = [{last}]\n", profile_without(""))
    };
    for last in [0, 1] {
        let mut card = base();
        write(&file([0, 0], last), &mut card).unwrap();
        let fits = crc16(&card[832..894]);
        // Low byte first, it is the checksum of XMP profile 3. High byte first, it takes the CRC back to 0,
        // and then the checksum of EXPO is also the one of 896 to 957 alone.
        let mut wrong = if last == 0 { vec![fits] } else { vec![fits, fits.swap_bytes()] };
        wrong.sort_unstable();
        let refused: Vec<u16> = (0..=u16::MAX)
            .filter(|v| match result(&file(v.to_le_bytes(), last)) {
                Ok(()) => false,
                Err(ErrorKind::Ambiguous) => true,
                Err(other) => panic!("{v}: {other:?}"),
            })
            .collect();
        assert_eq!(refused, wrong, "with {last} in byte 957");
        for v in [fits, fits.swap_bytes(), fits ^ 1, fits.swap_bytes() ^ 0x100] {
            card[894..896].copy_from_slice(&v.to_le_bytes());
            seal(&mut card[832..960]);
            let answer = read(&card, &mut String::new()).map(|_| ()).map_err(|e| (e.line, e.kind));
            assert_eq!(answer, if wrong.contains(&v) { Err((0, ErrorKind::Ambiguous)) } else { Ok(()) }, "a card with {v:#06x} and {last}");
        }
    }
}
