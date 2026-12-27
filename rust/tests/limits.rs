//! Every limit of SPEC.md, on both of its sides. The voltages matter most: a
//! wrong limit here can send too much voltage into a memory chip.
use ofp::{ErrorKind, seal, write};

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

fn result(file: &str) -> Result<(), ErrorKind> {
    let mut card = [1; 1024];
    card[2] = 0x12;
    seal(&mut card[..512]);
    write(file, &mut card).map(|_| ()).map_err(|e| e.kind)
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

/// Section 3.5: inside 640 to 959, but not on a checksum and not on a voltage.
#[test]
fn an_unknown_byte_cannot_hide_a_voltage() {
    let checksums = [702, 703, 766, 767, 830, 831, 958, 959];
    let voltages = [704, 705, 706, 708, 768, 769, 770, 772, 842, 843, 844, 882, 883, 884];
    let result = |at: u32, bytes: &str| result(&format!("{}[[unknown]]\nat = {at}\nbytes = [{bytes}]", profile_without("")));
    for at in 0..=1100 {
        let free = |at| (640..960).contains(&at) && !checksums.contains(&at) && !voltages.contains(&at);
        let right = |ok| if ok { Ok(()) } else { Err(ErrorKind::Value) };
        assert_eq!(result(at, "0x40"), right(free(at)), "one byte at {at}");
        assert_eq!(result(at, "0, 0x40"), right(free(at) && free(at + 1)), "two bytes at {at}");
    }
    assert_eq!(result(u32::MAX, "1"), Err(ErrorKind::Value));
    assert_eq!((result(890, "255"), result(890, "256")), (Ok(()), Err(ErrorKind::Value)));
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
