#!/usr/bin/env python3
"""Tests any tool against Open Fast Profile 0.1.

  python suite/run.py -- python ofp.py
  python suite/run.py -- path/to/your-tool

The tool must understand two commands:

  your-tool write FILE CARD_IN CARD_OUT
  your-tool read  CARD_IN FILE_OUT

A card is a raw binary file of 1,024 bytes. The exit code is 0 when the tool is done.
When it refuses, the exit code is 2 and it leaves no output file (section 9 of SPEC.md).
So a crash, which ends with another code, never looks like a refusal.
"""
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent


def load(path):
    """Hex files: one block of bytes after each comment line."""
    blocks = [""]
    for line in path.read_text().splitlines():
        if line.startswith("#"):
            blocks.append("")
        else:
            blocks[-1] += line
    return [bytes.fromhex(b) for b in blocks if b.strip()]


def program(tool):
    """Windows can't start a relative path with forward slashes, so we give it the full path."""
    return [os.path.abspath(tool[0]) if os.path.dirname(tool[0]) else tool[0], *tool[1:]]


def main():
    if "--" not in sys.argv or sys.argv[-1] == "--":
        sys.exit(__doc__)
    tool = program(sys.argv[sys.argv.index("--") + 1:])
    cards = [load(HERE / f"card-{c}.hex")[0] for c in "ab"]
    cards = [c[:512] + b"\x33" * 128 + c[640:] for c in cards]  # where the maker and the serial number are
    failed, total, said = [], 0, b""
    with tempfile.TemporaryDirectory() as folder:
        card, text, out = (pathlib.Path(folder) / n for n in ("card", "file.ofp.toml", "out"))

        def run(*args):
            """True if the tool is done, False if it refuses, None if it breaks section 9."""
            nonlocal said
            out.unlink(missing_ok=True)
            done = subprocess.run([*tool, *map(str, args)], capture_output=True, timeout=60)
            said = done.stdout + done.stderr
            return {0: True, 2: False}.get(done.returncode) if out.exists() == (done.returncode == 0) else None

        def keeps(path, *args):
            """Does the tool refuse, and leave this file as it was?"""
            before = path.read_bytes()
            code = subprocess.run([*tool, *map(str, args)], capture_output=True, timeout=60).returncode
            return code == 2 and path.exists() and path.read_bytes() == before

        def case(name, ok):
            nonlocal total
            total += 1
            if not ok:
                failed.append(name)
                print("FAILED", name)

        for file in sorted((HERE / "write").glob("*.toml")):
            want = load(file.with_name(file.name.replace(".ofp.toml", ".hex")))
            if [len(area) for area in want] != [320, 320]:
                sys.exit(f"the hex file of {file.name} must hold 320 bytes for each of the two cards")
            for base, area, letter in zip(cards, want, "ab"):
                card.write_bytes(base)
                right = base[:640] + area + base[960:]
                case(f"write/{file.name} on card-{letter}", run("write", file, card, out) and out.read_bytes() == right)
        card.write_bytes(cards[0])
        for file in sorted((HERE / "refuse").glob("*.toml")):
            case(f"refuse/{file.name}", run("write", file, card, out) is False)
        for name in ("refuse-31-damaged-base.hex", "refuse-33-not-ddr5.hex"):
            card.write_bytes(load(HERE / "read" / name)[0])
            case(f"write on read/{name}", run("write", HERE / "write" / "01-smallest.ofp.toml", card, out) is False)
        # The output must not be one of the inputs, also under another name. An old file stays when a tool refuses.
        smallest, again = (HERE / "write" / "01-smallest.ofp.toml").read_bytes(), folder + os.sep + "." + os.sep
        healthy, other = load(HERE / "read" / "05-exact-timings.hex")[0], pathlib.Path(folder) / "other"
        for name, start, args in (
            ("write over the old card", healthy, ("write", text, card, card)),
            ("write over the old card, with another spelling", healthy, ("write", text, card, again + "card")),
            ("write over the file", healthy, ("write", text, card, text)),
            ("read over the card", healthy, ("read", card, card)),
            ("read over the card, with another spelling", healthy, ("read", card, again + "card")),
            ("a refused write leaves an older output file", healthy[:512], ("write", text, card, other)),
            ("a refused read leaves an older output file", healthy[:512], ("read", card, other)),
        ):
            for path, content in ((card, start), (text, smallest), (other, b"older")):
                path.write_bytes(content)
            case(name, all([keeps(path, *args) for path in (card, text, other)]))
        for file in sorted((HERE / "read").glob("*.hex")):
            original = load(file)[0]
            if file.name.startswith("warn"):  # section 5: the tool must say something that it doesn't say without this profile
                card.write_bytes(original[:960] + bytes(64))
                run("read", card, out)
                usual = said
            card.write_bytes(original)
            read = run("read", card, out)
            if file.name.startswith("warn"):
                case(f"the warning of read/{file.name}", read and said != usual)
            if file.name.startswith("refuse"):
                case(f"read/{file.name}", read is False)
                continue
            if read:
                text.write_bytes(out.read_bytes())
                card.write_bytes(original[:640] + b"\xAA" * 320 + original[960:])
                read = run("write", text, card, out) and out.read_bytes() == original
            case(f"read/{file.name}", bool(read))
    print(f"{total - len(failed)} of {total} cases passed")
    sys.exit(bool(failed))


if __name__ == "__main__":
    main()
