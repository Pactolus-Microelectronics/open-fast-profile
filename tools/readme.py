#!/usr/bin/env python3
"""Runs every block of the README that is marked `sh` exactly as it stands there, so that the README stays true,
and gives every file in examples/ to both tools.

  python tools/readme.py rust/target/release/ofp

The README speaks of the reader's own card and tool. Here my-card.bin is a card of the suite, and
your-tool is the program given above. A new ```sh block in the README needs no change here.
"""
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "suite"))
from run import load  # noqa: E402


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Windows writes a log in an old code page, which lacks many letters
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    tool = os.path.abspath(sys.argv[1])
    if not os.path.isfile(tool):
        tool += ".exe"  # Windows
    if not os.path.isfile(tool):
        sys.exit(f"there is no program {sys.argv[1]}")
    readme = (ROOT / "README.md").read_text("utf-8")
    blocks = re.findall(r"^```(?:sh|bash|shell|console)\n(.*?)^```", readme, re.M | re.S)
    if not blocks:
        sys.exit("the README has no shell commands, so this check would check nothing")
    printed = ""
    with tempfile.TemporaryDirectory() as folder:
        # A copy, because the commands write files.
        repo, programs = pathlib.Path(folder) / "repo", pathlib.Path(folder) / "bin"
        shutil.copytree(ROOT, repo, ignore=shutil.ignore_patterns(".git", "target", "node_modules"))
        programs.mkdir()
        shutil.copy(tool, programs / ("your-tool" + pathlib.Path(tool).suffix))
        card = load(ROOT / "suite" / "read" / "02-two-profiles-from-a-retail-box.hex")[0]
        (repo / "my-card.bin").write_bytes(card)
        # Windows has a second bash in System32, which is WSL. which() finds the one on the path.
        bash = shutil.which("bash")
        env = {**os.environ, "PATH": str(programs) + os.pathsep + os.environ["PATH"]}
        for block in blocks:
            print(block, end="", flush=True)
            done = subprocess.run([bash, "-e", "-o", "pipefail", "-c", block], cwd=repo, env=env, stdout=subprocess.PIPE)
            printed += done.stdout.decode("utf-8", "replace")
            print(done.stdout.decode("utf-8", "replace"), flush=True)
            if done.returncode:
                sys.exit(f"a command of the README failed with code {done.returncode}")
        for example in sorted((repo / "examples").glob("*.toml")):
            cards = []
            for command in ([sys.executable, "ofp.py"], [tool]):
                subprocess.run([*command, "write", example, "my-card.bin", "example.bin"], cwd=repo, check=True)
                cards.append((repo / "example.bin").read_bytes())
            if cards[0] != cards[1]:
                sys.exit(f"the two tools don't agree on examples/{example.name}")
        if "new-card.bin" in readme and (repo / "new-card.bin").read_bytes() != card:
            sys.exit("the card that went into a file and back isn't the same")
    # The README says how many cases the suite has. A lost case or an old number shows up here.
    real = set(re.findall(r"of (\d+) cases passed", printed))
    said = {a or b for a, b in re.findall(r"(\d+) test cases|of (\d+) cases passed", readme)}
    if said != real:
        sys.exit(f"the README says {sorted(said)} test cases, the suite has {sorted(real)}")
    print(f"{len(blocks)} blocks of commands ran, the examples work, and the README has the right number of cases")


if __name__ == "__main__":
    main()
