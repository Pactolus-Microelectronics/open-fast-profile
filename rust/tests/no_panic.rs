//! No input may cause a panic: on a microcontroller a panic is a dead tool.
//! These tests run with overflow checks, so a sum that is too large counts too.
use ofp::*;

/// Every kind of line, so that a damaged copy reaches every part of the parser.
const FILE: &str = r#"ofp = "0.1" # comment
formats = "xmp+expo"

[[profile]]
name = "ALL-KEYS"
speed = 0x1770
cl = 38
trcd = 38
trp = 38
tras = 78
vdd_mv = 1250
cl_list = [36, 38, 0x28]

[profile.expo]
fine = false
trcd_ps = 12000

[xmp]
pmic = [1, 0xFF]
pad = 0

[expo]
revision = "1.1"

[[unknown]]
at = 839
bytes = [0x01, 2]

[evidence]
kind = "card"
note = "x"
"#;

/// A made-up card with a right base checksum.
fn blank() -> Vec<u8> {
    let mut card = vec![1; 1024];
    card[2] = 0x12;
    seal(&mut card[..512]);
    card
}
fn write_or_unchanged(text: &str, before: &[u8]) -> Result<Vec<u8>, Error> {
    let mut card = before.to_vec();
    match write(text, &mut card) {
        Ok(_) => Ok(card),
        Err(e) => {
            assert_eq!(card, before, "a refusal must change nothing: {e}");
            Err(e)
        }
    }
}
/// A small random generator, so that every run is the same.
struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % n
    }
    fn byte(&mut self) -> u8 {
        self.roll(256) as u8
    }
}

#[test]
fn small_functions() {
    for bytes in [&[][..], &[1], &[1, 2], &[1, 2, 3]] {
        for at in [0, 1, 2, 3, usize::MAX - 1, usize::MAX] {
            let there = at < bytes.len() && at + 1 < bytes.len();
            assert_eq!(get16(bytes, at) != 0, there, "{bytes:?} at {at}");
        }
        seal(&mut bytes.to_vec());
        crc16(bytes);
    }
    for mv in 0..=u16::MAX {
        volts(mv);
    }
}

#[test]
fn cards_of_any_length() {
    let long = [blank(), blank()].concat();
    for len in [0, 1, 2, 3, 509, 510, 511, 512, 640, 641, 832, 959, 960, 1022, 1023, 1025, 2048] {
        for card in [&vec![0; len], &vec![0x12; len], &vec![0xFF; len], &long[..len].to_vec()] {
            assert_eq!(write_or_unchanged(FILE, card), Err(Error { line: 0, kind: ErrorKind::Card }));
            assert_eq!(read(card, &mut String::new()), Err(Error { line: 0, kind: ErrorKind::Card }));
            assert!(len > 1024 || check(card) == 0);
            seals(card);
        }
    }
    assert!(write_or_unchanged(FILE, &blank()).is_ok());
}

/// Cards of random bytes. The seals are right on most of them, or no card
/// would get past the first check. What can be read must come back.
#[test]
fn random_cards() {
    let (mut dice, mut done) = (Dice(1), 0);
    let start = write_or_unchanged(FILE, &blank()).unwrap();
    for _ in 0..100_000 {
        let mut card = start.clone();
        let spoiled = [1, 5, 50, 1024][dice.roll(4)];
        for _ in 0..spoiled {
            let at = if dice.roll(2) == 0 { dice.roll(1024) } else { AREA + dice.roll(AREA_LEN) };
            card[at] = [0, 1, 0xFF, dice.byte()][dice.roll(4)];
        }
        if dice.roll(20) != 0 {
            card[2] = 0x12;
            card[640..643].copy_from_slice(&[0x0C, 0x4A, 0x30]);
            // A voltage that OFP can't describe is refused, so most cards get good ones.
            for at in [704, 705, 706, 708, 842, 843, 844] {
                card[at] = 0x20 + dice.roll(10) as u8;
            }
            for at in [704, 844] {
                card[at] = 0x30 + dice.roll(4) as u8;
            }
            if dice.roll(2) == 0 {
                card[768..832].fill(0);
                card[882..922].fill(0);
            }
            seal(&mut card[..512]);
            for (at, len) in BLOCKS {
                seal(&mut card[at..at + len]);
            }
        }
        let mut text = String::new();
        if read(&card, &mut text).is_ok() {
            done += 1;
            let mut wiped = card.clone();
            wiped[AREA..AREA + AREA_LEN].fill(0);
            assert_eq!(write_or_unchanged(&text, &wiped).as_ref(), Ok(&card), "\n{text}");
        }
    }
    println!("{done} of 100000 cards could be read");
    assert!(done > 30_000);
}

#[test]
fn damaged_text() {
    let card = blank();
    let odd = ["", "\0", "\r", "\n", "\t", "\"", "#", "\\", "[", "]", "=", ",", "-", "é", "\u{FEFF}", "\u{2028}", "\u{1F600}", "0", "99999999999"];
    for at in 0..=FILE.len() {
        let (before, after) = FILE.split_at(at);
        let _ = write_or_unchanged(before, &card);
        let _ = write_or_unchanged(after, &card);
        for c in odd {
            let _ = write_or_unchanged(&format!("{before}{c}{after}"), &card); // put in
            let _ = write_or_unchanged(&format!("{before}{c}{}", after.get(1..).unwrap_or("")), &card); // put in place of one
        }
    }
}
#[test]
fn random_text() {
    let (mut dice, card) = (Dice(2), blank());
    let words: Vec<&str> = FILE.split_inclusive([' ', '\n']).chain(["\u{1F600}", "\0", "\"", "[", "]", "65536", "4294967296"]).collect();
    for _ in 0..50_000 {
        let bytes: Vec<u8> = (0..dice.roll(200)).map(|_| dice.byte()).collect();
        let _ = write_or_unchanged(&String::from_utf8_lossy(&bytes), &card);
        let mut text = String::from("ofp = \"0.1\"\n");
        for _ in 0..dice.roll(40) {
            text += words[dice.roll(words.len())];
        }
        let _ = write_or_unchanged(&text, &card);
    }
}
#[test]
fn text_of_extreme_length() {
    let try_line = |line: &str| write_or_unchanged(&format!("{FILE}{line}"), &blank()).map_err(|e| e.kind);
    let long = 3_000_000;
    assert!(try_line(&format!("#{}", "\u{1F600}".repeat(long / 4))).is_ok());
    assert!(try_line(&format!("source = \"{}\"", "x".repeat(long))).is_ok());
    assert!(try_line(&" ".repeat(long)).is_ok());
    assert_eq!(try_line(&"x".repeat(long)), Err(ErrorKind::Form));
    assert_eq!(try_line(&"[".repeat(long)), Err(ErrorKind::Name));
    assert_eq!(try_line(&"\"".repeat(long)), Err(ErrorKind::Form));
    assert_eq!(try_line(&"=".repeat(long)), Err(ErrorKind::Form));
    assert_eq!(try_line(&format!("at = {}", "9".repeat(long))), Err(ErrorKind::Form));
    assert_eq!(try_line(&format!("at = 0x{}", "F".repeat(long))), Err(ErrorKind::Form));
    assert_eq!(try_line(&format!("at = [{}1]", "1, ".repeat(long / 3))), Err(ErrorKind::Form));

    // Only a second EXPO profile leaves so many bytes in a row free.
    let second = "[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250";
    let list = |n: usize| try_line(&format!("[[unknown]]\nat = 890\nbytes = [{}1]\n{second}", "1,".repeat(n - 1)));
    assert!(list(1).is_ok() && list(64).is_ok());
    assert_eq!(list(65), Err(ErrorKind::Form));

    // A file may be longer than 16 bits can count.
    let empty_lines = "\n".repeat(70_000);
    assert!(write_or_unchanged(&format!("{empty_lines}{FILE}{empty_lines}"), &blank()).is_ok());
    let late = write_or_unchanged(&format!("{empty_lines}{FILE}x"), &blank());
    assert_eq!(late, Err(Error { line: 70_001 + FILE.lines().count() as u32, kind: ErrorKind::Form }));
}

/// An output with room for a number of bytes.
struct Small(usize);
impl core::fmt::Write for Small {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        self.0 = self.0.checked_sub(s.len()).ok_or(core::fmt::Error)?;
        Ok(())
    }
}
#[test]
fn output_that_refuses_to_write() {
    let card = write_or_unchanged(FILE, &blank()).unwrap();
    let mut text = String::new();
    let unknown = read(&card, &mut text);
    assert!(unknown.is_ok());
    for room in 0..text.len() {
        assert_eq!(read(&card, &mut Small(room)), Err(Error { line: 0, kind: ErrorKind::Room }), "room for {room} bytes");
    }
    assert_eq!(read(&card, &mut Small(text.len())), unknown);
}
