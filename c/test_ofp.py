# SPDX-License-Identifier: Apache-2.0
"""Tests what suite/run.py can't see: does the program start, are its exit codes exact, does it touch
the right files, and are its messages of use?

  python test_ofp.py path/to/ofp
"""
import binascii
import os
import pathlib
import re
import subprocess
import sys
import tempfile

SUITE = pathlib.Path(__file__).resolve().parent.parent / "suite"
TOOL = os.path.abspath(sys.argv[1])
failed = total = 0


def check(name, ok, seen=""):
    global failed, total
    total += 1
    if not ok:
        failed += 1
        print("FAILED", ascii(name), ascii(seen))


def load(path):
    """The first block of a hex file."""
    block = ""
    for line in path.read_text().splitlines():
        if not line.startswith("#"):
            block += line
        elif block:
            break
    return bytes.fromhex(block)


def contents(folder):
    return {p.name: p.read_bytes() if p.is_file() else None for p in folder.iterdir()}


def run(folder, *args):
    """Exit code, error text, and the names of the files that are new, changed or gone."""
    before = contents(folder)
    done = subprocess.run([TOOL, *map(str, args)], cwd=folder, capture_output=True, timeout=60)
    after = contents(folder)
    changed = {n for n in before.keys() | after.keys() if before.get(n, 0) != after.get(n, 0)}
    text = done.stderr.decode("ascii", "replace").strip()
    if "Sanitizer" in text or "runtime error" in text:
        check(f"no report of a sanitizer for {args}", False, text[:300])
    return done.returncode, text, changed


def test_start(folder):
    """A program that can't start, for example without a DLL, would pass every refusal of the suite."""
    code, text, _ = run(folder)
    check("without arguments: exit code 1 and a usage text", code == 1 and "usage" in text, (code, text))
    if failed:
        sys.exit("The program doesn't start.")


def test_refusals(folder):
    """Exactly 2, no output file, an old one unchanged. A crash or a sanitizer has another code."""
    (folder / "old").write_bytes(b"old")
    for path in sorted((SUITE / "refuse").glob("*.toml")):
        for out in "new", "old":
            code, text, changed = run(folder, "write", path, "card", out)
            check(f"{path.name} to a file that is {out}", code == 2 and not changed, (code, text, changed))
    for path in sorted((SUITE / "read").glob("refuse*.hex")):
        (folder / "bad").write_bytes(load(path))
        code, text, changed = run(folder, "read", "bad", "new")
        check(path.name, code == 2 and not changed, (code, text, changed))


def test_names_of_files(folder):
    """Windows would turn a letter that its old 8-bit alphabet lacks into another one."""
    (folder / "kart-s.bin").write_bytes(b"a neighbour")
    for name in "kart-ş", "ğüİı", "漢字", "😀", "a b", "%n %s":
        (folder / f"{name}.toml").write_bytes((folder / "file").read_bytes())
        (folder / f"{name}.card").write_bytes((folder / "card").read_bytes())
        seen = run(folder, "write", f"{name}.toml", f"{name}.card", f"{name}.bin")
        check(f"write {name}", seen == (0, "", {f"{name}.bin"}), seen)
        seen = run(folder, "read", f"{name}.bin", folder / f"{name}.txt")
        check(f"read {name}", seen == (0, "", {f"{name}.txt"}), seen)
    if os.name == "nt":  # alphabet 1252 has no such letter; the message must not name kart-s then
        done = subprocess.run(f'chcp 1252 >nul & "{TOOL}" read "nothing-ş" new', shell=True, cwd=folder,
                              capture_output=True, creationflags=subprocess.CREATE_NEW_CONSOLE)
        check("a message names no other file", b"nothing-?" in done.stderr, done.stderr)
    code, text, changed = run(folder, "read", "nothing-ş", "new")
    check("an input that isn't there", code == 1 and "can't open" in text and not changed, (code, text, changed))


def test_same_file(folder):
    os.link(folder / "card", folder / "hard link")
    outs = ["card", "file", "./card", folder / "card", "hard link"]
    if os.name == "nt":
        outs.append("CARD")
    for out in outs:
        saved = {n: (folder / n).read_bytes() for n in ("card", "file")}
        code, text, changed = run(folder, "write", "file", "card", out)
        check(f"write to its own input: {out}", code == 1 and "same file" in text and not changed, (code, text, changed))
        for n, b in saved.items():
            (folder / n).write_bytes(b)
    code, text, changed = run(folder, "read", "done", "done")
    check("read to its own input", code == 1 and "same file" in text and not changed, (code, text, changed))


def test_saving(folder):
    """The old file stays whole until the new one is complete."""
    old = folder / "old file"
    old.write_bytes(b"old and precious")
    seen = run(folder, "write", "file", "card", "old file")
    check("an old file is replaced", seen == (0, "", {"old file"}) and old.read_bytes() == (folder / "done").read_bytes(), seen)

    def refused(name, out):
        code, text, changed = run(folder, "write", "file", "card", out)
        check(name, code == 1 and text.startswith("ofp: can't") and not changed, (code, text, changed))

    (folder / "a folder").mkdir()
    refused("the output is a folder", "a folder")
    refused("the output is in a folder that isn't there", "no/such/file")
    old.write_bytes(b"old and precious")
    os.chmod(old, 0o444)
    if os.name == "nt" or os.geteuid() != 0:  # root may write to a read-only file
        refused("the old file is read-only", "old file")
    os.chmod(old, 0o644)
    (folder / "old file.new").write_bytes(b"somebody else's")
    refused("the name for the new file is taken", "old file")
    (folder / "old file.new").unlink()
    if os.name == "nt":
        old.write_bytes(b"old and precious")
        with open(old, "rb"):
            refused("another program uses the old file", "old file")
    else:
        refused("a device", "/dev/null")
        os.symlink("old file", folder / "link")
        seen = run(folder, "write", "file", "card", "link")
        check("a link stays a link", seen == (0, "", {"old file", "link"}) and (folder / "link").is_symlink(), seen)


def test_places(folder):
    """A refusal names the line and the key. If something is missing, it is the line of the table."""
    top = 'ofp = "0.1"\n'
    profile = "[[profile]]\nspeed = 6400\ncl = 40\ntrcd = 40\ntrp = 40\ntras = 80\nvdd_mv = 1100\n"
    good = top + profile
    for text, line, key in [
        (good.replace("cl = 40\n", ""), 2, "cl"),
        (good.replace("vdd_mv = 1100\n", "[profile.expo]\nvdd_mv = 1100\n"), 2, "vdd_mv"),
        (good + profile.replace("trp = 40\n", ""), 9, "trp"),
        (good.replace("tras = 80", "tras = 999"), 2, "tras_ps"),
        (good + "[evidence]\n", 9, "kind"),
        (good + '[evidence]\nby = "me"\n[xmp]\npad = 0\n', 9, "kind"),
        (good + "[[unknown]]\nat = 839\n", 9, "bytes"),
        (good + "\n\n[[unknown]]\nbytes = [1]\n# the end\n", 11, "at"),
        (good + "[[unknown]]\nat = 706\nbytes = [1]\n", 9, "at"),
        (good + "[[unknown]]\nat = 703\nbytes = [1, 1]\n\n[xmp]\npad = 0\n", 9, "at"),
        (good + "[[unknown]]\nat = 959\nbytes = [1, 1]", 9, "at"),
        (good.replace("speed = 6400", "speed = 1"), 3, "speed"),
        (good.replace("cl = 40", "cl = forty"), 4, "cl"),
        (good + "cl = 40\n", 9, "cl"),
        (good + "[xmp]\n[xmp]\n", 10, ""),
        (good + "colour = 1\n", 9, ""),
        (top + "\n# nothing else\n", 0, ""),
    ]:
        (folder / "f").write_bytes(text.encode())
        code, seen, changed = run(folder, "write", "f", "card", "new")
        place = "refused: f" + (f", line {line}" if line else "") + (f", key {key}" if key else "") + ": "
        check(f"names {place}", code == 2 and place in seen and not changed, (code, seen))


def test_names(folder):
    """A stray byte behind a name costs one unknown byte, not the whole name (SPEC.md section 5)."""
    for stored, pad, name, unknown in [
        (b"ONE" + b" " * 13, b" ", "ONE", 0),
        (b"ONE" + b" " * 12 + b"\x80", b" ", "ONE", 1),
        (b"ONE" + b" " * 12 + b"x", b" ", "ONE            x", 0),
        (b"ONE" + b"\0" * 12 + b"x", b"\0", "ONE", 1),
        (b"ONE" + b"\0" * 12 + b"\xFF", b"\0", "ONE", 1),
        (b"ONE   " + b"\0" * 10, b"\0", "ONE   ", 0),
        (b"O\x01E" + b" " * 13, b" ", "O?E", 1),
        (b"ONE" + b"\0" * 13, b" ", "ONE", 13),
        (b"\x01" + b" " * 15, b" ", None, 1),
        (b"SIXTEEN LETTERS!", b"\0", "SIXTEEN LETTERS!", 0),
    ]:
        card = bytearray((folder / "done").read_bytes())
        card[654:702] = stored + pad * 32
        card[702:704] = binascii.crc_hqx(card[640:702], 0).to_bytes(2, "little")
        (folder / "named").write_bytes(card)
        code, seen, _ = run(folder, "read", "named", "text")
        text = (folder / "text").read_text() if code == 0 else seen
        found = re.search('^name = "(.*)"$', text, re.M)
        count = sum(b.count("0x") for b in re.findall("^bytes = (.*)$", text, re.M))
        check(f"name {stored}", (found and found[1], count) == (name, unknown), (found and found[1], count))


TESTS = [test_start, test_refusals, test_names_of_files, test_same_file, test_saving, test_places, test_names]
for test in TESTS:
    with tempfile.TemporaryDirectory() as name:
        folder = pathlib.Path(name).resolve()
        (folder / "card").write_bytes(load(SUITE / "card-a.hex"))
        (folder / "file").write_bytes(sorted((SUITE / "write").glob("*.toml"))[0].read_bytes())
        if test is not test_start:
            run(folder, "write", "file", "card", "done")
        test(folder)
print(f"{total - failed} of {total} checks passed")
sys.exit(bool(failed))
