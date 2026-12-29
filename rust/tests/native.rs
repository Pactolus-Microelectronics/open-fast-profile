//! The OFP profile on the card (CARD.md).
#![allow(clippy::unwrap_used)]
use ofp::native::*;

fn card_a() -> Vec<u8> {
    let hex: String = include_str!("../../suite/card-a.hex").lines().filter(|l| !l.starts_with('#')).flat_map(|l| l.chars()).filter(|c| c.is_ascii_hexdigit()).collect();
    (0..1024).map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap()).collect()
}
const FILE: &str = include_str!("../../examples/ddr5-6000-cl38.ofp.toml");
fn made() -> Vec<u8> {
    let mut c = card_a();
    ofp::write(FILE, &mut c).unwrap();
    c
}
fn mert() -> Native {
    Native { second: false, source: Source::Label, speed: 6000, ticks: [38, 38, 38, 78], vdd_mv: 1250, vddq_mv: 1250, date: [26, 12, 29], by: *b"Mert Efe   " }
}
/// The example of CARD.md, byte for byte.
#[test]
fn the_example() {
    let mut c = made();
    put(&mut c, &mert()).unwrap();
    assert_eq!(look(&c), (State::Right, Some(mert())));
    let head = [b'O', b'F', b'P', 0x11, 0x70, 0x17, 38, 38, 38, 78, 125, 125, 0x26, 0x12, 0x29];
    assert_eq!(c[960..975], head);
    assert_eq!(&c[975..986], b"Mert Efe   ");
    let hex: String = c[960..992].iter().map(|b| format!("{b:02X} ")).collect();
    println!("{hex}");
    assert_eq!(c[..960], made()[..960]);
    assert_eq!(c[992..], made()[992..]);
}
#[test]
fn it_never_changes_what_a_0_1_tool_reads() {
    let (mut c, mut a, mut b) = (made(), String::new(), String::new());
    ofp::read(&c, &mut a).unwrap();
    put(&mut c, &mert()).unwrap();
    ofp::read(&c, &mut b).unwrap();
    assert_eq!(a, b);
    ofp::write(&a, &mut c).unwrap();
    assert_eq!(look(&c).0, State::Right);
}
/// Every single changed byte is noticed, and gets the right name.
#[test]
fn every_changed_byte() {
    let mut c = made();
    put(&mut c, &mert()).unwrap();
    for at in 640..992 {
        for with in 1..=255u8 {
            c[at] ^= with;
            let state = look(&c).0;
            let right = if at < 960 { State::Changed } else { State::Damaged };
            assert_eq!(state, right, "byte {at} ^ {with}");
            c[at] ^= with;
        }
    }
}
/// A changed voltage with a new checksum is healthy for XMP. The seal still notices it.
#[test]
fn a_new_checksum_does_not_help() {
    let mut c = made();
    put(&mut c, &mert()).unwrap();
    for (at, len) in ofp::BLOCKS {
        for i in at..at + len - 2 {
            let was = c[at..at + len].to_vec();
            c[i] ^= 0x04;
            ofp::seal(&mut c[at..at + len]);
            assert_eq!((ofp::check(&c), look(&c).0), (15, State::Changed));
            c[at..at + len].copy_from_slice(&was);
        }
    }
}
#[test]
fn it_refuses() {
    let good = made();
    let mut c = good.clone();
    let mut no = |n: Native, why: Refusal| {
        assert_eq!(put(&mut c, &n), Err(why), "{n:?}");
        assert_eq!(c, good);
    };
    no(Native { speed: 6400, ..mert() }, Refusal::Contradicts);
    no(Native { vdd_mv: 1200, ..mert() }, Refusal::Contradicts);
    no(Native { vddq_mv: 1300, ..mert() }, Refusal::Contradicts);
    for i in 0..4 {
        let mut n = mert();
        n.ticks[i] += 2;
        no(n, Refusal::Contradicts);
    }
    no(Native { second: true, ..mert() }, Refusal::Contradicts);
    no(Native { vdd_mv: 1260, ..mert() }, Refusal::Value);
    no(Native { vdd_mv: 1550, ..mert() }, Refusal::Value);
    no(Native { date: [26, 13, 1], ..mert() }, Refusal::Value);
    no(Native { date: [26, 0, 0], ..mert() }, Refusal::Value);
    no(Native { by: *b"Mert\x01Efe   ", ..mert() }, Refusal::Value);
    // Data of the maker, also when only one byte of it stands there.
    for at in 960..992 {
        let mut c = good.clone();
        c[at] = 7;
        let was = c.clone();
        assert_eq!((put(&mut c, &mert()), look(&c).0), (Err(Refusal::Taken), State::Taken), "{at}");
        assert_eq!(c, was);
    }
    // An XMP user profile, which is 64 bytes with a right checksum.
    let mut c = good.clone();
    c[1000] = 9;
    ofp::seal(&mut c[960..1024]);
    assert_eq!((put(&mut c, &mert()), look(&c).0), (Err(Refusal::Taken), State::Taken));
    // A damaged card, and no card at all.
    let mut c = good.clone();
    c[720] ^= 1;
    assert_eq!(put(&mut c, &mert()), Err(Refusal::Card));
    assert_eq!(put(&mut [], &mert()), Err(Refusal::Card));
    assert_eq!(look(&[]).0, State::Taken);
}
/// The maker's own data behind the 32 bytes stays. By chance, both together can be an XMP user profile.
#[test]
fn by_chance() {
    let mut c = made();
    put(&mut c, &mert()).unwrap();
    let sum = ofp::crc16(&c[960..1022]);
    let mut c = made();
    c[1022..].copy_from_slice(&sum.to_le_bytes());
    let was = c.clone();
    assert_eq!(put(&mut c, &mert()), Err(Refusal::Chance));
    assert_eq!(c, was);
    put(&mut c, &Native { date: [26, 12, 30], ..mert() }).unwrap();
    assert_eq!(look(&c).0, State::Right);
}
#[test]
fn remove_only_ours() {
    let mut c = made();
    assert!(!remove(&mut c));
    put(&mut c, &mert()).unwrap();
    c[970] ^= 1; // also a damaged one
    assert!(remove(&mut c));
    assert_eq!(c, made());
    c[970] = 1;
    assert!(!remove(&mut c));
}
/// With zeros behind the 32 bytes, no profile is also an XMP user profile. The checksum decides that, and it
/// has 65,536 values, so we try them all by changing the date, the name and the source.
#[test]
fn never_an_xmp_user_profile() {
    let mut seen = std::collections::HashSet::new();
    let mut c = made();
    for i in 0..600_000u32 {
        let mut n = mert();
        n.by[..4].copy_from_slice(&[b' ' + (i % 95) as u8, b' ' + (i / 95 % 95) as u8, b' ' + (i / 9025 % 95) as u8, b'x']);
        put(&mut c, &n).unwrap();
        assert!(!ofp::has_user_profile_behind(&c));
        seen.insert([c[990], c[991]]);
    }
    assert!(seen.len() > 65_000, "{}", seen.len());
}
