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
NOISE = ["", "0", "9", '"', "#", "[", "]", "=", " ", "_", "-", "\t", ".", "x", "X", "A", ","]
LINES = """fine = true;cl_list = [20, 98];tck_ps = 65535;trc_ps = 1;at = 0x3B0;bytes = [0, 0];[[unknown]];boost = 255;pad = 0x20;
vpp_mv = 2100;speed = 0x1900;=;[];a = [1,];cl = 32 32;"cl" = 1;name = "";x;skip = true;[profile.xmp];[profile.expo];[[profile]]""".replace("\n", "").split(";")
TICKS, VOLTS = range(1, 1000), range(1000, 1501, 50)
NUMBERS = {"speed": range(3200, 12801), "cl": range(20, 99, 2), "trcd": TICKS, "trp": TICKS, "tras": TICKS, "vdd_mv": VOLTS, "vddq_mv": VOLTS,
           "vpp_mv": range(1500, 2101, 50), "vmc_mv": VOLTS, "command_rate": range(4), "boost": range(256)}
# Section 3.5: the bytes that an [[unknown]] must not touch, always or sometimes. The interesting places are these and the ones beside them.
EDGES = [at for first, last in ((640, 643), (702, 706), (708, 710), (766, 770), (772, 774), (830, 835), (842, 844), (846, 847),
                                (882, 884), (886, 887), (896, 898), (900, 900), (958, 960)) for at in range(first, last + 1)]
EDGES += [643, 896, 897, 898, 900] * 3  # more often, because more than the place decides about these
SECOND = ["[[profile]]", "speed = 6000", "cl = 38", "trcd = 38", "trp = 38", "tras = 78", "vdd_mv = 1250"]


def crc16(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = (crc << 1 ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return crc


def other_number(rnd, line, edge=0.04):
    """The same key with another number: usually an allowed one, sometimes one at a limit or just outside."""
    key = line.partition("=")[0].strip()
    allowed = NUMBERS.get(key) or (range(1, 65536) if key.endswith(("_ps", "_ns")) else None)
    if not allowed:
        return line
    usual = allowed[:100] if allowed is TICKS else allowed  # more ticks give timings that don't fit into 16 bits
    number = rnd.choice(usual if rnd.random() > edge else [allowed[0] - allowed.step, allowed[0], allowed[-1], allowed[-1] + allowed.step])
    return f"{key} = {rnd.choice(['%d', '0x%x', '0x%04X']) % number}"


def near_an_edge(rnd):
    return rnd.choice(EDGES) + rnd.choice([-1, 0, 0, 1])


def add_unknown(rnd, text):
    """An [[unknown]] at an edge of section 3.5. What it may touch depends on the formats and on the second
    profile, which may stand behind it. So these change too."""
    top = next((i for i, line in enumerate(text) if line.startswith("ofp")), None)
    if top is not None and "formats" not in "".join(text) and rnd.random() < 0.3:
        text.insert(top + 1, f'formats = "{rnd.choice(["xmp", "expo"])}"')
    at = near_an_edge(rnd)
    parts = [["[[unknown]]", f"at = {place}", f"bytes = {[rnd.randrange(256) for _ in range(rnd.choice([1] * 7 + [2, 3, 57, 64, 65]))]}"]
             for place in rnd.choice([[at]] * 4 + [[at, at]] * 2 + [[at, near_an_edge(rnd)]])]
    if text.count("[[profile]]") == 1 and rnd.random() < 0.6:
        parts.insert(rnd.randrange(len(parts) + 1), SECOND)
        if rnd.random() < 0.5:
            parts.append([f"[profile.{rnd.choice(['xmp', 'expo', 'expo'])}]", "skip = true"])
    text += [line for part in parts for line in part]


def random_file(rnd, seeds, lines):
    """One of the seeds with other numbers and a few mistakes. The numbers test the arithmetic, the mistakes the parser."""
    change = rnd.choice([0, 0.2, 0.7])
    text = [other_number(rnd, line) if rnd.random() < change else line for line in rnd.choice(seeds).split("\n")]
    mistakes = rnd.choice([0, 0, 1, 1, 2, 4])
    if rnd.random() < 0.4:
        add_unknown(rnd, text)
        mistakes = rnd.choice([0, 0, 0, mistakes])  # or most of these files would be refused for another reason
    for _ in range(mistakes):
        kind, at = rnd.randrange(6), rnd.randrange(len(text) + 1)
        if kind == 0 and at < len(text):
            del text[at]
        elif kind == 4:
            text.insert(at, other_number(rnd, rnd.choice(list(NUMBERS)), 0.5))
        elif kind == 5:
            text.insert(at, rnd.choice(text or lines))
        elif kind < 3:
            text.insert(at, rnd.choice(lines))
        elif at < len(text) and text[at]:
            c = rnd.randrange(len(text[at]))
            text[at] = text[at][:c] + rnd.choice(NOISE) + text[at][c + rnd.randrange(2):]
    return rnd.choice(["\n"] * 9 + ["\r\n"]).join(text)


def almost_xmp(rnd, expo):
    """Bytes 894 and 895 for an EXPO block that begins with these 62 bytes, so that it would also be an XMP profile (the
    finished card in section 3.5). They are the right checksum of the 62 bytes, and that makes XMP profile 3. Or they are the same
    with the high byte first. Then the CRC is 0 again, so that the checksum of EXPO also fits bytes 896 to 957 alone, and
    that makes a user profile. One in three has a wrong bit, and must be accepted."""
    crc = crc16(expo) ^ rnd.choice([0, 0, 1 << rnd.randrange(16)])
    return crc.to_bytes(2, rnd.choice(["little", "big"]))


def finished_file(rnd, known):
    """A file with such an EXPO block, and the card for it. The suite says which bytes the file gives without the last lines."""
    text, base, area = rnd.choice(known)
    text += f"\n[[unknown]]\nat = 894\nbytes = {list(almost_xmp(rnd, area[192:254]))}\n"
    if rnd.random() < 0.7:  # something for the user profile, sometimes 0. Without a second EXPO profile, 900 is the last forbidden byte
        text += f"[[unknown]]\nat = {rnd.choice([901, 957, rnd.randrange(901, 958)])}\nbytes = [{rnd.choice([0, 1, rnd.randrange(256)])}]\n"
    if rnd.random() < 0.2:  # and one more byte in front, so that the checksum doesn't fit any more
        text += f"[[unknown]]\nat = {rnd.randrange(836, 842)}\nbytes = [{rnd.randrange(256)}]\n"
    return text, base[:512] + rnd.randbytes(512)


def random_base(rnd, bases):
    """A card whose public half has other numbers, because many values come from there. Behind it there
    may be a serial number and old profiles. One card in 30 is damaged, and must be refused."""
    card = bytearray(rnd.choice(bases))
    card[512:] = rnd.choice([bytes(512), rnd.randbytes(512)])
    for _ in range(rnd.choice([0, 0, 1, 3])):
        card[rnd.choice([*range(40, 48), *range(70, 94), 198, 199])] = rnd.randrange(256)
    card[510:512] = crc16(card[:510]).to_bytes(2, "little")
    if rnd.random() < 1 / 30:
        card[rnd.randrange(512)] ^= 1 << rnd.randrange(8)
    return bytes(card)


def random_card(rnd, seeds):
    card = bytearray(rnd.choice(seeds))
    if rnd.random() < 0.3:  # one format isn't there, but often one byte of it is left
        first, end = rnd.choice([(640, 832), (832, 960)])
        card[first:end] = bytes(end - first)
        card[rnd.choice([at for at in EDGES if first <= at < end])] = rnd.choice([0, rnd.randrange(256), rnd.randrange(256)])
    for _ in range(rnd.choice([0, 1, 1, 2, 4, 10])):
        at, kind = rnd.choice([rnd.randrange(640, 960), min(max(near_an_edge(rnd), 640), 959)]), rnd.randrange(3)
        if kind == 0:
            card[at] = rnd.randrange(256)
        elif kind == 1:
            card[at] ^= 1 << rnd.randrange(8)
        else:
            end = min(at + rnd.randrange(1, 40), 960)
            card[at:end] = bytes(end - at)
    if rnd.random() < 0.15:
        card[894:896] = almost_xmp(rnd, card[832:894])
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
            try:
                done = subprocess.run([*tool, *map(str, args)], capture_output=True, timeout=60)
            except subprocess.TimeoutExpired:
                return "didn't end after 60 seconds"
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
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Windows writes a log in an old code page, which lacks many letters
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
    lines = [x for p in sorted((suite / "refuse").glob("*.toml")) for x in p.read_text("utf-8", "replace").split("\n")]
    lines += LINES * (len(lines) // len(LINES) + 1)  # half of all, however many cases the suite has
    cards = [load(p)[0] for p in sorted((suite / "read").glob("*.hex"))]
    known = [(p.read_text("utf-8"), base, area) for p in sorted((suite / "write").glob("*.toml"))
             for base, area in zip(bases, load(p.with_name(p.name.replace(".ofp.toml", ".hex")))) if area[192:196] == b"EXPO"]

    # All random choices happen here, in one order. The comparing below runs side by side.
    files = [finished_file(rnd, known) if rnd.random() < 0.1 else (random_file(rnd, seeds, lines), random_base(rnd, bases)) for _ in range(o.files)]
    jobs = [("file", text.encode(), base) for text, base in files]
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
