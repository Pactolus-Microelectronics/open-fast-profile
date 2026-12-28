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


def has_reason(text):
    """The reader checks its own text at the end. That must never be what notices a bad card."""
    return text.startswith("ofp: refused: ") and "internal" not in text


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


# ---- section 3.5: the bytes that an [[unknown]] must leave alone, and the finished card ----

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


TESTS = [test_start, test_refusals, test_names_of_files, test_same_file, test_saving, test_places, test_names,
         test_forbidden_bytes, test_third_profile_switch, test_order_in_the_file, test_finished_card,
         test_checksums_of_zero, test_drafts, test_reading_what_no_file_may_say]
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
