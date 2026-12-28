//! The program `ofp`: two commands, an exit code, and no output file when it
//! refuses (section 9 of SPEC.md). What the bytes must be is tested in suite.rs.
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::{env, fs};

const FILE: &str = "ofp = \"0.1\"\n\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250\n";

/// An empty folder for one test.
fn folder(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}
fn card() -> Vec<u8> {
    let mut card = vec![1; 1024];
    card[2] = 0x12;
    ofp::seal(&mut card[..512]);
    card
}
fn ofp<S: AsRef<OsStr>>(args: &[S]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_ofp"));
    command.args(args);
    command
}
/// The exit code and the output file, if there is one.
fn run(command: &str, inputs: &[&Path], out: &Path) -> (Option<i32>, Option<Vec<u8>>) {
    let mut args = vec![OsStr::new(command)];
    args.extend(inputs.iter().map(|p| p.as_os_str()));
    args.push(out.as_os_str());
    (ofp(&args).output().unwrap().status.code(), fs::read(out).ok())
}

#[test]
fn write_and_read() {
    let folder = folder("write_and_read");
    let [file, old, new, text] = ["file", "old", "new", "text"].map(|n| folder.join(n));
    fs::write(&file, FILE).unwrap();
    fs::write(&old, card()).unwrap();
    let mut right = card();
    ofp::write(FILE, &mut right).unwrap();
    assert_eq!(run("write", &[&file, &old], &new), (Some(0), Some(right)));
    assert_eq!(fs::read(&old).unwrap(), card(), "the input card stays as it is");
    assert_eq!(run("read", &[&new], &text), (Some(0), Some(FILE.into())));
}

#[test]
fn a_refusal_has_another_exit_code_and_no_file() {
    let folder = folder("refusal");
    let [file, wrong, latin, old, short, out] = ["file", "wrong", "latin", "old", "short", "out"].map(|n| folder.join(n));
    fs::write(&file, FILE).unwrap();
    fs::write(&wrong, FILE.replace("38", "37")).unwrap();
    fs::write(&latin, b"# \xE9\nofp = \"0.1\"").unwrap();
    fs::write(&old, card()).unwrap();
    fs::write(&short, &card()[..512]).unwrap();
    for (command, inputs) in [
        ("write", &[&*wrong, &*old][..]),
        ("write", &[&latin, &old]),
        ("write", &[&file, &short]),
        ("write", &[&file, &folder.join("not there")]),
        ("read", &[&old]), // no profile
        ("read", &[&short]),
        ("read", &[]),
        ("wirte", &[&file, &old]),
    ] {
        assert_eq!(run(command, inputs, &out), (Some(2), None), "{command} {inputs:?}");
    }
}

/// Section 9: if the output is an input, also under another name, nobody may lose the only copy of a card.
#[test]
fn the_output_must_not_be_an_input() {
    let folder = folder("same_file");
    let [file, card_in] = ["file", "card"].map(|n| folder.join(n));
    let mut full = card();
    ofp::write(FILE, &mut full).unwrap();
    fs::write(&file, FILE).unwrap();
    fs::write(&card_in, &full).unwrap();
    let other_way = folder.join("..").join("same_file").join("card");
    #[cfg(unix)]
    let more = {
        std::os::unix::fs::symlink(&card_in, folder.join("link")).unwrap();
        fs::hard_link(&card_in, folder.join("hard")).unwrap();
        ["link", "hard"]
    };
    #[cfg(not(unix))]
    let more = ["CARD", "Card"];
    for name in [&card_in, &other_way, &folder.join(more[0]), &folder.join(more[1])] {
        assert_eq!(run("write", &[&file, &card_in], name), (Some(2), Some(full.clone())), "write to {}", name.display());
        assert_eq!(run("read", &[&card_in], name), (Some(2), Some(full.clone())), "read to {}", name.display());
    }
    assert_eq!(run("write", &[&file, &card_in], &file), (Some(2), Some(FILE.into())));
    // A copy with the same content is another file.
    let copy = folder.join("copy");
    fs::write(&copy, &full).unwrap();
    assert_eq!(run("write", &[&file, &card_in], &copy).0, Some(0));
}

/// Section 5: bytes 960 to 1023 can hold a profile that no file can show, so the reader must say it.
#[test]
fn a_user_profile_behind_the_area() {
    let folder = folder("user_profile");
    let [card_in, text] = ["card", "text"].map(|n| folder.join(n));
    let mut full = card();
    ofp::write(FILE, &mut full).unwrap();
    let says = |change: &dyn Fn(&mut Vec<u8>)| {
        let mut card = full.clone();
        card[960..].fill(0);
        change(&mut card);
        fs::write(&card_in, &card).unwrap();
        let done = ofp(&[OsStr::new("read"), card_in.as_os_str(), text.as_os_str()]).output().unwrap();
        assert_eq!((done.status.code(), fs::read_to_string(&text).unwrap()), (Some(0), FILE.to_string()));
        String::from_utf8(done.stderr).unwrap().contains("XMP user profile")
    };
    assert!(!says(&|_| {}), "nothing is there");
    assert!(!says(&|card| card[960..].fill(255)), "no right checksum");
    assert!(says(&|card| card.copy_within(704..768, 960)));
    assert!(!says(&|card| {
        card.copy_within(704..768, 960);
        card[961] ^= 1;
    }));
}

/// `ofp read card file | head -0` must still write the file.
#[test]
fn nobody_reads_the_message() {
    let folder = folder("no_reader");
    let [new, text] = ["new", "text"].map(|n| folder.join(n));
    let mut written = card();
    ofp::write(FILE, &mut written).unwrap();
    fs::write(&new, written).unwrap();
    // A pipe into a program that has already ended.
    let mut gone = ofp(&["nothing"]).stdin(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
    let writer = gone.stdin.take().unwrap();
    gone.wait().unwrap();
    let status = ofp(&[OsStr::new("read"), new.as_os_str(), text.as_os_str()]).stdout(Stdio::from(writer)).status().unwrap();
    assert_eq!((status.code(), fs::read_to_string(&text).ok()), (Some(0), Some(FILE.into())));
}

#[test]
fn a_file_name_that_is_not_unicode() {
    #[cfg(windows)]
    let name: OsString = std::os::windows::ffi::OsStringExt::from_wide(&[0xD800]);
    #[cfg(not(windows))]
    let name: OsString = std::os::unix::ffi::OsStringExt::from_vec(vec![0xFF]);
    assert_eq!(ofp(&[OsStr::new("read"), &name, &name]).output().unwrap().status.code(), Some(2));
}
