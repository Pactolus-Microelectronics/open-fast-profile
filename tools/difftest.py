#!/usr/bin/env python3
"""Do several OFP tools give the same answer on files and cards that nobody planned?

  python tools/difftest.py --files 2000 --cards 500 -- python ofp.py -- rust/target/release/ofp

Each tool follows the command line of the test suite, and refuses with exit code 2, so
that a crash doesn't look like a refusal. The script makes random files and cards, right
and damaged ones, from the cases of the suite. All tools must refuse the same ones and
write the same bytes. Two tools may describe a card with different text, but each text
must give the same card back in every tool.

The same seed always gives the same files and cards.
"""
import argparse
import concurrent.futures
import os
import pathlib
import random
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "suite"))
from run import load, program  # noqa: E402

BLOCKS = ((640, 702), (704, 766), (768, 830), (832, 958))
NOISE = ["", "0", "9", '"', "#", "[", "]", "=", " ", "_", "-", "\t", ".", "x", "A", ","]
LINES = """fine = true;cl_list = [20, 98];tck_ps = 65535;trc_ps = 1;at = 0x3B0;bytes = [0, 0];[[unknown]];boost = 255;pad = 0x20;
vpp_mv = 2100;speed = 0x1900;=;[];a = [1,];cl = 32 32;"cl" = 1;name = "";x;skip = true;[profile.xmp];[profile.expo];[[profile]]""".replace("\n", "").split(";")


def crc16(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = (crc << 1 ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return crc


def random_file(rnd, seeds, lines):
    text = rnd.choice(seeds).split("\n")
    for _ in range(rnd.choice([0, 1, 1, 2, 3, 5])):
        kind, at = rnd.randrange(4), rnd.randrange(len(text) + 1)
        if kind == 0 and at < len(text):
            del text[at]
        elif kind < 3:
            text.insert(at, rnd.choice(lines))
        elif at < len(text) and text[at]:
            c = rnd.randrange(len(text[at]))
            text[at] = text[at][:c] + rnd.choice(NOISE) + text[at][c + rnd.randrange(2):]
    return "\n".join(text)


def random_base(rnd, bases):
    """A healthy card whose public half has other numbers, because many values come from there."""
    card = bytearray(rnd.choice(bases))
    for _ in range(rnd.choice([0, 0, 1, 3])):
        card[rnd.choice([*range(40, 48), *range(70, 94), 198, 199])] = rnd.randrange(256)
    card[510:512] = crc16(card[:510]).to_bytes(2, "little")
    return bytes(card)


def random_card(rnd, seeds):
    card = bytearray(rnd.choice(seeds))
    for _ in range(rnd.choice([0, 1, 1, 2, 4, 10])):
        at, kind = rnd.randrange(640, 960), rnd.randrange(3)
        if kind == 0:
            card[at] = rnd.randrange(256)
        elif kind == 1:
            card[at] ^= 1 << rnd.randrange(8)
        else:
            end = min(at + rnd.randrange(1, 40), 960)
            card[at:end] = bytes(end - at)
    if rnd.random() < 0.95:
        for start, end in BLOCKS:
            card[end:end + 2] = crc16(card[start:end]).to_bytes(2, "little")
    return bytes(card)


def compare(tools, kind, text, card):
    """Give one file or one card to every tool. Returns what the first tool did with it, and
    all the answers if they aren't the same: bytes, None for refused, or a text that says what broke."""
    with tempfile.TemporaryDirectory() as folder:
        file, card_in, out = (pathlib.Path(folder) / n for n in ("file.ofp.toml", "card", "out"))
        card_in.write_bytes(card)

        def ask(tool, *args):
            out.unlink(missing_ok=True)
            done = subprocess.run([*tool, *map(str, args)], capture_output=True, timeout=60)
            if done.returncode not in (0, 2):
                return f"crashed with code {done.returncode}: {done.stderr[-200:]!r}"
            if out.exists() != (done.returncode == 0):
                return "ended with 0, but there is no file" if done.returncode == 0 else "refused, but left a file"
            return out.read_bytes() if done.returncode == 0 else None

        def write_all(text):
            file.write_bytes(text)
            return [ask(t, "write", file, card_in, out) for t in tools]

        if kind == "file":
            answers = write_all(text)
            same = all(a == answers[0] and not isinstance(a, str) for a in answers)
            return "refused" if answers[0] is None else "written", None if same else answers
        texts = [ask(t, "read", card_in, out) for t in tools]
        result = "refused" if texts[0] is None else "read"
        if any(isinstance(t, str) or (t is None) != (texts[0] is None) for t in texts):
            return result, texts
        for text in set(texts) - {None}:
            answers = write_all(text)
            if any(back != card for back in answers):
                return result, answers
        return result, None


def main():
    split = [i for i, a in enumerate(sys.argv) if a == "--"] + [len(sys.argv)]
    tools = [sys.argv[a + 1:b] for a, b in zip(split, split[1:])]
    options = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    options.add_argument("--files", type=int, default=500)
    options.add_argument("--cards", type=int, default=100)
    options.add_argument("--seed", type=int, default=1)
    options.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1), help="how many comparisons run side by side")
    o = options.parse_args(sys.argv[1:split[0]])
    if len(tools) < 2 or not all(tools):
        options.error("give at least two tools, each after its own --")
    tools = [program(t) for t in tools]
    rnd, count, bad = random.Random(o.seed), {"written": 0, "read": 0, "refused": 0}, 0
    suite = ROOT / "suite"
    bases = [load(suite / f"card-{c}.hex")[0] for c in "ab"]
    seeds = [p.read_text("utf-8") for p in sorted((suite / "write").glob("*.toml"))]
    lines = LINES + [x for p in sorted((suite / "refuse").glob("*.toml")) for x in p.read_text("utf-8", "replace").split("\n")]
    cards = [load(p)[0] for p in sorted((suite / "read").glob("*.hex"))]

    # All random choices happen here, in one order. The comparing below runs side by side.
    jobs = [("file", random_file(rnd, seeds, lines).encode(), random_base(rnd, bases)) for _ in range(o.files)]
    jobs += [("card", None, random_card(rnd, cards)) for _ in range(o.cards)]
    print(f"to repeat: --seed {o.seed} --files {o.files} --cards {o.cards}", flush=True)
    with concurrent.futures.ThreadPoolExecutor(o.jobs) as pool:
        for (kind, text, card), (result, answers) in zip(jobs, pool.map(lambda job: compare(tools, *job), jobs)):
            count[result] += 1
            if answers:
                bad += 1
                if bad <= 5:
                    print(f"DIFFERENT, {kind}\n{text.decode() if text else ''}\ncard {card.hex()}")
                    for tool, a in zip(tools, answers):
                        print("  ", " ".join(tool), "->", "refused" if a is None else a if isinstance(a, str) else f"{len(a)} bytes")
    print(f"{count['written']} files written, {count['read']} cards read, {count['refused']} refused, {bad} different")
    sys.exit(bool(bad))


if __name__ == "__main__":
    main()
