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
