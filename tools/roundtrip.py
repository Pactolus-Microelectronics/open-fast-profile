#!/usr/bin/env python3
"""Checks that a tool reads a card as clearly as it was written.

  python tools/roundtrip.py -- python ofp.py

SPEC.md only says that a reader *should* use few [[unknown]] bytes and leave out what the rules already
give. So suite/run.py can't demand it: a reader that misunderstands a byte still passes, because
the byte comes back through [[unknown]]. From our own tools we demand it. Each file of suite/write and
examples that has no [[unknown]] goes onto a card and is read back. Then it must have no [[unknown]]
either, and no more settings than before.
"""
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "suite"))
from run import load, program  # noqa: E402


def settings(text):
    """The lines `key = value`, without the ones in [evidence], which never reach the card."""
    lines = [line.strip() for line in text.split("\n[evidence]")[0].splitlines()]
    return [line for line in lines if "=" in line and not line.startswith("#")]


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Windows writes a log in an old code page, which lacks many letters
    if sys.argv[1:2] != ["--"] or len(sys.argv) < 3:
        sys.exit(__doc__)
    tool = program(sys.argv[2:])
    seen = wrong = 0
    with tempfile.TemporaryDirectory() as folder:
        base, card, back = (pathlib.Path(folder) / n for n in ("base", "card", "back.ofp.toml"))
        for file in [*sorted((ROOT / "suite" / "write").glob("*.toml")), *sorted((ROOT / "examples").glob("*.toml"))]:
            text = file.read_text("utf-8")
            if "[[unknown]]" in text:
                continue
            for letter in "ab":
                base.write_bytes(load(ROOT / "suite" / f"card-{letter}.hex")[0])
                subprocess.run([*tool, "write", str(file), str(base), str(card)], check=True, timeout=60)
                subprocess.run([*tool, "read", str(card), str(back)], check=True, timeout=60, stdout=subprocess.DEVNULL)
                again = back.read_text("utf-8")
                seen += 1
                if "[[unknown]]" in again or len(settings(again)) > len(settings(text)):
                    wrong += 1
                    print(f"NOT CLEAR {file.parent.name}/{file.name} on card-{letter} comes back as\n{again}")
    print(f"{seen - wrong} of {seen} files came back as clear as they were")
    sys.exit(bool(wrong) or not seen)


if __name__ == "__main__":
    main()
