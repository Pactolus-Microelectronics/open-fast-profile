# SPDX-License-Identifier: Apache-2.0
"""Tests what suite/run.py can't see: does the program start, are its exit codes exact, does it touch
the right files, and are its messages of use?

  python test_ofp.py path/to/ofp
"""
import binascii
import ctypes
import itertools
import os
import pathlib
import random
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


def has_reason(text):
    """The reader checks its own text at the end. That must never be what notices a bad card."""
    return text.startswith("ofp: refused: ") and "internal" not in text


def test_start(folder):
    """If the program can't start, for example without a DLL, all other tests would fail. So we stop here."""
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
        check(path.name, code == 2 and not changed and has_reason(text), (code, text, changed))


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
    """Section 9: exactly 2, whatever the path looks like, and both inputs stay as they were."""
    (folder / "sub").mkdir()
    paths = ["{}", "./{}", "sub/../{}", f"{folder}/{{}}", "hard link to {}"]
    for name in "card", "file":
        os.link(folder / name, folder / f"hard link to {name}")
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(folder), str(folder / "junction"))
        paths += ["{}.", ".\\{}", f"\\\\?\\{folder}\\{{}}", "junction/{}"]
    try:
        for name in "card", "file":
            os.symlink(name, folder / f"link to {name}")
        os.symlink(folder, folder / "link", target_is_directory=True)
        paths += ["link to {}", "link/{}"]
    except OSError:
        print("not tested here: symbolic links, because Windows doesn't let this user make them")

    def refused(*args):
        code, text, changed = run(folder, *args)
        check(f"the same file: {args}", code == 2 and has_reason(text) and "same file" in text and not changed,
              (code, text, changed))

    for path in paths:
        card, file = path.format("card"), path.format("file")
        refused("write", "file", "card", card)
        refused("write", "file", "card", file)
        refused("write", "file", card, "card")
        refused("write", file, "card", "file")
        refused("read", "card", card)
        refused("read", card, "card")
    if os.name == "nt":
        refused("write", "file", "card", "CARD")
        refused("read", "CARD", "card")
    refused("read", "done", "./done")  # a card that could be read

    # Files are compared, not names and not bytes.
    (folder / "twin").write_bytes((folder / "card").read_bytes())
    for out in "sub/card", "twin":
        code, text, _ = run(folder, "write", "file", "card", out)
        check(f"another file: {out}", (code, text) == (0, "") and (folder / out).read_bytes() == (folder / "done").read_bytes(),
              (code, text))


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


# ---- short files, written and read ----

def crc(data):
    """Section 4.4, from Python's library, so that a mistake in ofp.c can't hide here."""
    return binascii.crc_hqx(data, 0)


TOP = 'ofp = "0.1"\n'
ONE = """
[[profile]]
speed = 6400
cl = 32
trcd = 39
trp = 39
tras = 102
vdd_mv = 1400
"""
TWO = ONE.replace("tras = 102", "tras = 103")


def unknown(at, *data):
    return f"[[unknown]]\nat = {at}\nbytes = [{', '.join(map(str, data))}]\n"


def plain_card(folder):
    """The card of ONE. If this one were refused, too, a test that compares with it would prove nothing."""
    card = write(folder, ONE)
    check("the plain file is accepted", card != 2)
    return card


def write(folder, text, top=TOP):
    """The new card, or the exit code. A refusal must end with exactly 2 and leave no file behind."""
    (folder / "f").write_bytes((top + text).encode())
    (folder / "new").unlink(missing_ok=True)
    code, seen, changed = run(folder, "write", "f", "card", "new")
    if code == 0:
        return (folder / "new").read_bytes()
    check("a refusal is clean", code == 2 and has_reason(seen) and not changed, (code, seen, changed))
    return code


def read(folder, card):
    """The text, or the exit code. The four checksums are repaired first."""
    card = bytearray(card)
    for start, end in (640, 702), (704, 766), (768, 830), (832, 958):
        card[end:end + 2] = crc(card[start:end]).to_bytes(2, "little")
    (folder / "c").write_bytes(card)
    (folder / "t").unlink(missing_ok=True)
    code, seen, changed = run(folder, "read", "c", "t")
    if code == 0:
        text = (folder / "t").read_text()
        again = write(folder, text, "")
        check("the text gives the same card", again == bytes(card), text)
        return text
    check("a refusal is clean", code == 2 and has_reason(seen) and not changed, (code, seen, changed))
    return code


# ---- section 3: comments and the length of a file ----

def test_comments(folder):
    """Any text, but no control character except the tab, wherever the comment stands."""
    plain = plain_card(folder)
    top = 'ofp = "0.1" '
    for number in [*range(32), 127]:
        if number in (9, 10):  # the tab is allowed, and a line feed ends the comment
            continue
        text = f"# before{chr(number)}behind"
        for place, start, rest in [
            ("above ofp", f"{text}\n{TOP}", ONE), ("behind ofp", f"{top}{text}\n", ONE),
            ("behind a table", TOP, ONE.replace("[[profile]]", f"[[profile]] {text}")),
            ("on a line of its own", TOP, f"{ONE}{text}\n"), ("at the end of the file", TOP, ONE + text),
            ("as the last character", TOP, f"{ONE}#{chr(number)}"),
        ]:
            check(f"control character {number} {place}", write(folder, rest, start) == 2)
    for text in "\t", "a\tb\t", "\u015f\u20ac\U0001f600", "\x80\x85\x9f\u2028", '"\\ = [[x]] # #', "":
        for start, rest in (f"#{text}\n{TOP}", ONE), (f"{top}#{text}\r\n", ONE), (TOP, f"{ONE}#{text}"):
            check(f"a comment with {text!r}", write(folder, rest, start) == plain)


def test_carriage_returns(folder):
    """It belongs to a line feed. Alone it ends no line, also when nothing stands behind it."""
    plain = plain_card(folder)
    for name, text, good in [
        ("the last line ends with CR LF", ONE + "# x\r\n", True),
        ("only CR LF in the last line", ONE + "\r\n", True),
        ("a comment, then the file ends", ONE + "# x\r", False),
        ("an empty comment, then the file ends", ONE + "#\r", False),
        ("an item, then the file ends", ONE[:-1] + "\r", False),
        ("a table, then the file ends", ONE + "[xmp]\r", False),
        ("nothing else in the last line", ONE + "\r", False),
        ("spaces, then the file ends", ONE + "  \r", False),
        ("twice behind a comment", ONE + "# x\r\r\n", False),
        ("twice behind an item", ONE[:-1] + "\r\r\n", False),
        ("alone between two lines", ONE.replace("cl = 32\n", "cl = 32\r"), False),
    ]:
        check(f"carriage return: {name}", write(folder, text) == (plain if good else 2))


def test_long_files(folder):
    """Section 3 sets no limit. What stands behind the long part must count, too."""
    plain = plain_card(folder)
    lines, line = ("# " + "x" * 97 + "\n") * 50_000, "# " + "x" * 5_000_000 + "\n"
    for name, long in ("many lines", lines), ("a long line", line):
        check(f"a long file: {name}", write(folder, ONE.replace("cl = 32\n", f"cl = 32\n{long}")) == plain)
        check(f"a mistake behind {name}", write(folder, f"{ONE}{long}x\n") == 2)
    # The program reads 65,536 bytes first and then doubles that. A file may end exactly there, or beside it.
    for size in (size + more for size in (65536, 131072) for more in (-1, 0, 1)):
        fill = "#" * (size - len(TOP + ONE))
        check(f"a file of {size} bytes", write(folder, ONE + fill) == plain)
        check(f"a mistake at the end of {size} bytes", write(folder, f"{ONE}{fill[2:]}\nx") == 2)


def run_with_little_memory(folder, *args):
    """Exit code and error text. The program gets 32 MB, from a job object of 64-bit Windows."""
    windows, system = ctypes.WinDLL("kernel32"), ctypes.WinDLL("ntdll")
    windows.CreateJobObjectW.restype = ctypes.c_void_p
    job = ctypes.c_void_p(windows.CreateJobObjectW(None, None))
    limits = (ctypes.c_size_t * 18)()  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    limits[2], limits[14] = 0x100, 32 << 20  # LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY, ProcessMemoryLimit
    windows.SetInformationJobObject(job, 9, limits, ctypes.sizeof(limits))
    program = subprocess.Popen([TOOL, *args], cwd=folder, stderr=subprocess.PIPE, creationflags=4)  # CREATE_SUSPENDED
    handle = ctypes.c_void_p(int(program._handle))
    windows.AssignProcessToJobObject(job, handle)
    system.NtResumeProcess(handle)
    text = program.communicate(timeout=60)[1].decode("ascii", "replace").strip()
    windows.CloseHandle(job)
    return program.returncode, text


def test_little_memory(folder):
    """Section 3: a tool with little memory may refuse a long file, and must say so."""
    if os.name != "nt" or sys.maxsize < 2 ** 32:
        return print("not tested here: a long file and little memory, only 64-bit Windows can do that")
    seen = run_with_little_memory(folder, "write", "file", "card", "new")
    if "AddressSanitizer: out of memory" in seen[1]:
        return print("not tested here: little memory, because the address sanitizer needs more for itself")
    check("enough memory for a short file", seen == (0, ""), seen)
    (folder / "new").unlink(missing_ok=True)
    (folder / "long").write_bytes((TOP + ONE).encode() + b"#" * 40_000_000)
    for name, args in [("file", ("write", "long", "card", "new")), ("card", ("write", "file", "long", "new")),
                       ("card to read", ("read", "long", "new"))]:
        code, text = run_with_little_memory(folder, *args)
        check(f"too little memory for a long {name}", code == 2 and has_reason(text) and "memory" in text
              and not (folder / "new").exists(), (code, text))
    seen = run(folder, "write", "long", "card", "new")
    check("enough memory for the long file", seen[0] == 0, seen)


# ---- section 3.5: the bytes that an [[unknown]] must leave alone, and the finished card ----

def test_forbidden_bytes(folder):
    """
    All allowed bytes together must be accepted, and each forbidden one alone must be refused. So a byte
    that the code forgets shows, and one that it forbids without a reason, too.
    """
    always = {702, 703, 766, 767, 830, 831, 958, 959, 704, 705, 706, 708, 768, 769, 770, 772,
              842, 843, 844, 882, 883, 884, 709, 710, 773, 774, 846, 847, 886, 887,
              640, 641, 642, 832, 833, 834, 835}
    user = {896, 897, 898, 900}
    without_expo = 'ofp = "0.1"\nformats = "xmp"\n'
    for name, top, text, more, alone in [
        ("one profile", TOP, ONE, user, always | user),
        ("two profiles", TOP, ONE + TWO, set(), always),
        ("the second one not in EXPO", TOP, ONE + TWO + "[profile.expo]\nskip = true\n", user, user),
        ("the second one not in XMP", TOP, ONE + TWO + "[profile.xmp]\nskip = true\n", set(), set()),
        ("two profiles without EXPO", without_expo, ONE + TWO, set(range(832, 960)), set(range(832, 960))),
    ]:
        allowed = [at for at in range(640, 960) if at not in always | more]
        # 0xFB is every bit but the one worth 4, so byte 643 is allowed too
        done = write(folder, text + "".join(unknown(at, 0xFB) for at in allowed), top)
        check(f"allowed bytes with {name}", done != 2 and all(done[at] == 0xFB for at in allowed))
        for at in sorted(alone):
            check(f"byte {at} with {name}", write(folder, text + unknown(at, 0), top) == 2)


def test_third_profile_switch(folder):
    """Byte 643 may have every value without the bit worth 4, in each [[unknown]] by itself."""
    for value in 0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 32, 64, 128, 0xFB, 0xFC, 0xFF:
        done = write(folder, ONE + unknown(643, value))
        check(f"byte 643 with {value}", done == 2 if value & 4 else done != 2 and done[643] == value)
    check("a later one corrects it", write(folder, ONE + unknown(643, 4) + unknown(643, 1)) == 2)
    check("an earlier one was right", write(folder, ONE + unknown(643, 1) + unknown(643, 4)) == 2)
    check("the bit in the bytes behind it", write(folder, ONE + unknown(643, 1, 4, 5)) != 2)
    done = bytearray(write(folder, ONE))
    for value, wanted in (3, True), (0xFB, True), (5, False), (4, False):
        done[643] = value
        check(f"reads byte 643 with {value}", (read(folder, done) != 2) == wanted)


def test_order_in_the_file(folder):
    """The last row of the table waits for the end of the file. The order of the tables changes nothing."""
    late = unknown(896, 1, 2, 3, 4, 5)
    wanted = write(folder, ONE + TWO + late)
    check("behind the second profile", wanted != 2 and wanted[896:901] == bytes([1, 2, 3, 4, 5]))
    check("before the second profile", write(folder, ONE + late + TWO) == wanted)
    check("before both", write(folder, late + ONE + TWO) == wanted)
    check("before a skip that is false", write(folder, ONE + TWO + late + "[profile.expo]\nskip = false\n") == wanted)
    check("before a skip in EXPO", write(folder, ONE + TWO + late + "[profile.expo]\nskip = true\n") == 2)
    check("before a skip in XMP", write(folder, ONE + TWO + late + "[profile.xmp]\nskip = true\n") != 2)
    check("the first profile's skip is another one",
          write(folder, ONE + "[profile.expo]\nskip = true\n" + late + TWO) != 2)
    check("a second profile, but only for XMP",
          write(folder, ONE + TWO + late, 'ofp = "0.1"\nformats = "xmp"\n') == 2)

    # The message names the first [[unknown]] that is wrong, although the end of the file decides.
    for text, line in [
        (ONE + unknown(888, 1) + late, 12),
        (ONE + late + late, 9),
        (ONE + unknown(888, 1) + unknown(900, 0) + "[evidence]\nkind = \"label\"\n\n", 12),
        (ONE + late + TWO + "[profile.expo]\nskip = true\n", 9),
        (ONE + unknown(888, 1) + unknown(845, 0, 0) + "\n", 12),
        (ONE + unknown(643, 7), 9),
        # one that the end of the file decides, and one that is wrong in any case
        (ONE + late + unknown(845, 0, 0), 9),
        (ONE + late + unknown(845, 0, 0) + TWO, 12),
        (ONE + unknown(845, 0, 0) + late, 9),
        (ONE + unknown(845, 0, 0) + unknown(643, 7) + TWO, 9),
        # an error of another kind behind it
        (ONE + unknown(845, 0, 0) + "[xmp]\npad = 7\n", 9),
        (ONE + unknown(845, 0, 0) + "[[unknown]]\nat = 888\n", 9),
    ]:
        (folder / "f").write_bytes(('ofp = "0.1"' + text).encode())
        code, seen, _ = run(folder, "write", "f", "card", "new")
        check(f"names line {line}", code == 2 and f"f, line {line}, key at: " in seen, seen)


def test_finished_card(folder):
    """Is the EXPO block also another XMP profile? Only the finished card can say so."""
    plain = write(folder, ONE + TWO)
    third = crc(plain[832:894])  # low byte first in 894 and 895, it makes XMP profile 3 complete
    low, high = third & 255, third >> 8
    check("two different bytes, or this tests nothing", low != high)
    alone = write(folder, ONE)
    single = crc(alone[832:894])
    # The checksum of 832 to 895 is 0 with the high byte first. Then 958 and 959 belong to 896 to 957, too.
    for name, text, code in [
        ("XMP profile 3", ONE + TWO + unknown(894, low, high), 2),
        ("one bit beside it", ONE + TWO + unknown(894, low ^ 1, high), 0),
        ("the other bit beside it", ONE + TWO + unknown(894, low, high ^ 128), 0),
        ("a user profile", ONE + TWO + unknown(894, high, low), 2),
        ("one bit beside that", ONE + TWO + unknown(894, high ^ 1, low), 0),
        ("XMP profile 3 behind one EXPO profile", ONE + unknown(894, single & 255, single >> 8), 2),
        ("an empty user profile is none", ONE + unknown(894, single >> 8, single & 255), 0),
        ("only its first byte", ONE + TWO + unknown(894, high, low, 1, *[0] * 61), 2),
        ("only its byte 899", ONE + unknown(894, single >> 8, single & 255) + unknown(899, 1), 2),
        ("only its last byte", ONE + unknown(894, single >> 8, single & 255) + unknown(957, 1), 2),
        ("all of it is 0", ONE + TWO + unknown(894, high, low, *[0] * 62), 0),
        ("a later [[unknown]] repairs it", ONE + TWO + unknown(894, low, high) + unknown(839, 1), 0),
        ("an earlier one repairs it", ONE + TWO + unknown(839, 1) + unknown(894, low, high), 0),
        ("the same place again", ONE + TWO + unknown(894, low, high) + unknown(894, 0, 0), 0),
        ("the last one does it", ONE + TWO + unknown(894, 0, 0) + unknown(894, low, high), 2),
    ]:
        for order in text, text.replace(TWO, "") + TWO if TWO in text else text:
            done = write(folder, order)
            check(f"writes {name}", (done == 2) == (code == 2))
        if code == 0 and done != 2:
            check(f"reads {name}", read(folder, done) != 2)
    code, seen, _ = run(folder, "write", "f", "card", "new")  # the last file of the list
    check("the message helps", code == 2 and "refused: f: " in seen and "tras_ps" in seen and "XMP" in seen, seen)
    for name, two_bytes in ("XMP profile 3", (low, high)), ("a user profile", (high, low)):
        bad = bytearray(plain)
        bad[894:896] = two_bytes
        check(f"refuses to read {name}", read(folder, bad) == 2)


def test_checksums_of_zero(folder):
    """0000 is a checksum like every other one, and an empty place holds it already."""
    def search(text, start, end, first):
        """A trc_ps in the last [profile.expo] of `text` with which the bytes have the checksum 0."""
        card = bytearray(write(folder, text.replace("TRC", "1")))
        for trc in range(1, 65536):
            card[first:first + 2] = trc.to_bytes(2, "little")
            if crc(card[start:end]) == 0:
                return trc
        sys.exit("no such trc_ps")

    # The checksum of 832 to 893 is 0, and so are bytes 894 and 895: one EXPO profile, no [[unknown]].
    text = ONE + "[profile.expo]\ntrc_ps = TRC\n"
    trc = search(text, 832, 894, 856)
    check("XMP profile 3 with 0000", write(folder, text.replace("TRC", str(trc))) == 2)
    check("1 ps more", write(folder, text.replace("TRC", str(trc % 65535 + 1))) != 2)
    # The rest of the second EXPO profile, 896 to 957, has the checksum 0 and isn't empty.
    text = ONE + TWO + "[profile.expo]\ntrc_ps = TRC\n"
    trc = search(text, 896, 958, 896)
    card = write(folder, text.replace("TRC", str(trc)))
    check("a user profile needs 958 and 959 too", card != 2 and crc(card[896:958]) == 0 != crc(card[832:958]))
    state = crc(card[832:894])
    done = write(folder, text.replace("TRC", str(trc)) + unknown(894, state >> 8, state & 255))
    check("a user profile with 0000", done == 2)


def test_drafts(folder):
    """
    The reader builds drafts that lack their [[unknown]]. A draft may look like another XMP profile while
    the card doesn't; that is no reason to refuse it, or to use more [[unknown]] than it needs.
    """
    text = ONE + "[profile.expo]\ntrc_ps = TRC\n"
    card = bytearray(write(folder, text.replace("TRC", "1")))
    for trc in range(1, 65536):
        card[856:858] = trc.to_bytes(2, "little")
        if crc(card[832:894]) == 0:
            break
    finished = text.replace("TRC", str(trc)) + unknown(839, 1)
    done = write(folder, finished)
    check("the draft is refused", write(folder, text.replace("TRC", str(trc))) == 2)
    check("the finished card isn't", done != 2)
    seen = read(folder, done)
    check("reading it needs one unknown byte", seen != 2 and re.findall("^bytes = .*$", seen, re.M) == ["bytes = [0x01]"], seen)


def test_reading_what_no_file_may_say(folder):
    """Section 5: a byte that only a forbidden [[unknown]] could give. Again all others in one go."""
    one, two = write(folder, ONE), write(folder, ONE + TWO)
    xmp = write(folder, ONE, 'ofp = "0.1"\nformats = "xmp"\n')
    expo = write(folder, ONE, 'ofp = "0.1"\nformats = "expo"\n')
    checksums = {702, 703, 766, 767, 830, 831, 958, 959}
    no_xmp = {640, 641, 642, 704, 705, 706, 708, 709, 710}
    no_second_xmp, no_second_expo = {768, 769, 770, 772, 773, 774}, {882, 883, 884, 886, 887, 896, 897, 898, 900}
    for name, card, forbidden in [
        ("XMP alone", xmp, no_second_xmp | set(range(832, 958))),
        ("EXPO alone", expo, no_xmp | no_second_xmp | no_second_expo),
        ("one profile", one, no_second_xmp | no_second_expo),
        ("two profiles", two, set()),
    ]:
        strange = bytearray(card)
        for at in range(640, 960):
            if card[at] == 0 and at not in checksums | forbidden:
                strange[at] = 1
        check(f"{name}, all that is allowed", read(folder, strange) != 2)
        for at in sorted(forbidden):
            strange = bytearray(card)
            strange[at] = 1  # as a clock byte, this gives a profile with 0 V
            check(f"{name}, byte {at}", read(folder, strange) == 2)
    for name, at in ("XMP", 709), ("EXPO", 846):
        strange = bytearray(one)
        strange[at:at + 2] = bytes(2)
        check(f"letters of {name} without a profile", read(folder, strange) == 2)


# Where the eight finer timings stand in a profile, and the card byte that each one comes from (sections 3.2, 4.2 and
# 4.3). In XMP a copied byte follows each of them.
XMP_FINER = [(31, 70), (34, 76), (37, 79), (40, 85), (43, 88), (46, 73), (49, 91), (52, 84)]
XMP_COPIES = [(33, 72), (36, 78), (39, 81), (42, 87), (45, 90), (48, 75), (51, 93), (54, 84)]
EXPO_FINER = [(24, 70), (26, 73), (28, 76), (30, 79), (32, 84), (34, 85), (36, 88), (38, 91)]


def unknown_finer_bytes(card, at, finer, copies, speed, fine):
    """How few of the finer bytes of the profile at `at` can be unknown, with this value of `fine`?"""
    if not fine:
        return sum(card[at + i] != 0 for first, _ in finer for i in (first, first + 1)) + sum(card[at + i] != 0 for i, _ in copies)
    wrong = sum(card[at + i] != card[source] for i, source in copies)
    for i, source in finer:
        rule = card[84] * 2000000 // speed if source == 84 else card[source] + card[source + 1] * 256
        wrong += card[at + i] + card[at + i + 1] == 0 != rule  # a key can't say 0, only its rule can
    return wrong


def finer_in(text):
    """For each profile of a file: speed and `fine` in XMP, then in EXPO. And the places of all unknown bytes."""
    profiles = []
    for part in text.split("[[profile]]\n")[1:]:
        shared, *rest = re.split(r"^(\[.*\])\n", part, flags=re.M)
        tables = dict(zip(rest[::2], rest[1::2]))

        def value(key, header, usual):
            found = [re.search(f"^{key} = (.*)$", table, re.M) for table in (tables.get(header, ""), shared)]
            return next((f[1] for f in found if f), usual)

        profiles.append([(int(value("speed", header, 0)), value("fine", header, usual) == "true")
                         for header, usual in (("[profile.xmp]", "false"), ("[profile.expo]", "true"))])
    unknown = re.findall(r"^at = (\d+)\nbytes = \[(.*)\]$", text, re.M)
    return profiles, {int(at) + i for at, data in unknown for i in range(data.count("0x"))}


def test_fine(folder):
    """
    Section 5: `fine` is true for a format if that leaves fewer unknown bytes. In EXPO, byte 838 says for both profiles if
    they have finer timings, so they are judged together.
    """
    def judge(name, card):
        """Returns the values of `fine` in XMP and in EXPO, and how many unknown bytes the best and the second best give."""
        text = read(folder, card)
        if text == 2:
            return check(f"{name}: can be read", False)
        profiles, unknown = finer_in(text)
        result = []
        for format, (starts, finer, copies) in enumerate([((704, 768), XMP_FINER, XMP_COPIES), ((842, 882), EXPO_FINER, [])]):
            there = [n for n, at in enumerate(starts) if any(card[at + 5 - format:at + 7 - format])]  # tck_ps isn't 0
            costs = {}
            for fine in itertools.product([False, True], repeat=len(there)):
                costs[fine] = sum(unknown_finer_bytes(card, starts[n], finer, copies, profiles[n][format][0], f)
                                  for n, f in zip(there, fine))
                if format == 1 and there:
                    costs[fine] += card[838] != sum((1, 16)[n] for n, f in zip(there, fine) if f)
            chosen = tuple(profiles[n][format][1] for n in there)
            places = {838} if format else set()
            for at in starts:
                places |= {at + i for first, _ in finer for i in (first, first + 1)} | {at + i for i, _ in copies}
            check(f"{name}: the fewest unknown bytes", costs[chosen] == min(costs.values()) == len(unknown & places),
                  (chosen, costs, sorted(unknown)))
            for i, fine in enumerate(chosen):  # equally many isn't fewer
                other = chosen[:i] + (False,) + chosen[i + 1:]
                check(f"{name}: true only if that is fewer", not fine or costs[other] > costs[chosen], (chosen, costs))
            result.append((chosen, costs))
        if not any(fine for chosen, _ in result for fine in chosen):
            check(f"{name}: no finer timing without `fine`", not re.search("^(trrd_l|tccd_|tfaw|trtp)", text, re.M), text)
        return result

    def finer_expo(card, at, *values):
        for (i, _), value in zip(EXPO_FINER, values):
            card[at + i:at + i + 2] = value.to_bytes(2, "little")

    usual = (folder / "card").read_bytes()
    one, two = write(folder, ONE), write(folder, ONE + TWO)
    xmp, expo = (write(folder, ONE + TWO, f'ofp = "0.1"\nformats = "{name}"\n') for name in ("xmp", "expo"))

    # One strange byte is one unknown byte, and no reason for 15 more.
    for at in range(704 + 31, 704 + 55):
        strange = bytearray(one)
        strange[at] = 7
        judge(f"only byte {at}", strange)
    for at in range(842 + 24, 842 + 40):
        strange = bytearray(expo)
        strange[838] = 16
        finer_expo(strange, 842, *[0] * 8)
        strange[at] = 7
        judge(f"only byte {at}", strange)
    # Each profile alone gives 4 or 5 unknown bytes, plus one if byte 838 is wrong. Only both together are better.
    both = bytearray(expo)
    both[838] = 0
    for at in 842, 882:
        finer_expo(both, at, 257, 1, 1, 1, 0, 0, 0, 0)
    seen = judge("only both together", both)
    check("only both together: true", seen and seen[1] == ((True, True), {(False, False): 10, (False, True): 10,
                                                                         (True, False): 10, (True, True): 9}), seen)

    dice, ties = random.Random(1), 0
    for number in range(120):
        base = bytearray(usual)  # a public part with zeros in it: there a rule gives 0
        for source in range(70, 94):
            base[source] *= dice.random() < 0.7
        base[510:512] = crc(base[:510]).to_bytes(2, "little")
        (folder / "card").write_bytes(base)
        card = bytearray(dice.choice([one, two, two, xmp, expo]))
        card[:640] = base[:640]
        card[838] = dice.choice([0, 1, 16, 17, 2]) if card[832] else 0
        for at, finer, copies in (704, XMP_FINER, XMP_COPIES), (768, XMP_FINER, XMP_COPIES), (842, EXPO_FINER, []), (882, EXPO_FINER, []):
            zeros = dice.random()
            for i, source in finer + copies if any(card[at + 4:at + 7]) else []:
                size = 1 if (i, source) in copies else 2
                kept = base[source:source + size] if source != 84 or size == 1 else b"\x10\x27"
                card[at + i:at + i + size] = bytes(size) if dice.random() < zeros else dice.choice([kept, dice.randbytes(size)])
        for chosen, costs in judge(f"random card {number}", card) or []:
            ties += list(costs.values()).count(min(costs.values())) > 1 and len(costs) > 1
    check("some ties among them, or this tests less", ties >= 5, ties)


def test_second_user_profile(folder):
    """Section 5: no file can show bytes 960 to 1023, so the reader says it when they hold a profile."""
    healthy = (folder / "done").read_bytes()
    profile = bytes([0x30, 0x22, 0x22, 0, 0x22]) + bytes(range(57))
    right = profile + crc(profile).to_bytes(2, "little")
    only_the_last, only_the_first = bytes(61) + b"\x01", b"\x80" + bytes(61)
    run(folder, "read", "done", "usual")
    for name, end, warns in [
        ("a user profile", right, True),
        ("only its last byte", only_the_last + crc(only_the_last).to_bytes(2, "little"), True),
        ("only its first byte", only_the_first + crc(only_the_first).to_bytes(2, "little"), True),
        ("64 zeros", bytes(64), False),
        ("zeros with a wrong checksum", bytes(62) + b"\x01\x00", False),
        ("the checksum with the high byte first", right[:62] + right[:61:-1], False),
        ("one bit beside it in 1022", right[:62] + bytes([right[62] ^ 1, right[63]]), False),
        ("one bit beside it in 1023", right[:62] + bytes([right[62], right[63] ^ 128]), False),
        ("64 times 0xFF", b"\xFF" * 64, False),
    ]:
        (folder / "c").write_bytes(healthy[:960] + end)
        (folder / "t").unlink(missing_ok=True)
        code, text, changed = run(folder, "read", "c", "t")
        check(f"bytes 960 to 1023 with {name}: the file is written", code == 0 and changed == {"t"}
              and (folder / "t").read_bytes() == (folder / "usual").read_bytes(), (code, text, changed))
        check(f"bytes 960 to 1023 with {name}: the warning", "user profile" in text and "c: " in text if warns else text == "",
              text)
    check("two different bytes in the checksum, or this tests less", right[62] != right[63])
    # Writing changes nothing there, so there is nothing to say.
    (folder / "c").write_bytes(healthy[:960] + right)
    seen = run(folder, "write", "file", "c", "new")
    check("writing keeps the user profile", seen == (0, "", {"new"}) and (folder / "new").read_bytes()[960:] == right, seen)


TESTS = [test_start, test_refusals, test_names_of_files, test_same_file, test_saving, test_places, test_names,
         test_comments, test_carriage_returns, test_long_files, test_little_memory, test_forbidden_bytes,
         test_third_profile_switch, test_order_in_the_file, test_finished_card, test_checksums_of_zero, test_drafts,
         test_reading_what_no_file_may_say, test_fine, test_second_user_profile]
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
