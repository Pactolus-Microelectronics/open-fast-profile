#!/usr/bin/env python3
"""The OFP profile on the card (CARD.md): 32 bytes in plain numbers, behind XMP and EXPO.

  python native.py look CARD                         what stands in bytes 960 to 991?
  python native.py put CARD_IN CARD_OUT --speed 6000 --ticks 38 38 38 78 --vdd 1250 \\
                   [--vddq 1250] [--second] [--by "Mert Efe"] [--date 2026-12-29] [--source label]

It only reads and writes files, and never talks to a memory stick. It needs Python 3.9 and no packages.
Exit code: 0 when it is done, 2 when it refuses. After a refusal there is no output file.
"""
import argparse
import datetime
import os
import sys
import zlib

SOURCES = ["not stated", "label", "report", "card", "measured"]
AT, END, BY = 960, 992, 11


def crc16(data):
    c = 0
    for b in data:
        c ^= b << 8
        for _ in range(8):
            c = (c << 1 ^ (0x1021 if c & 0x8000 else 0)) & 0xFFFF
    return c


def own_sum(b):
    """The checksum of the 32 bytes: the CRC of XMP, and then its two bytes XOR the letters O and F."""
    return crc16(b[:30]) ^ int.from_bytes(b"OF", "little")


def word(card, at):
    return card[at] | card[at + 1] << 8


def volt(byte):
    return (byte >> 5) * 1000 + (byte & 31) * 50


def healthy(card):
    """A DDR5 card of 1,024 bytes, and all five checksums are right."""
    blocks = [(0, 510), (640, 702), (704, 766), (768, 830), (832, 958)]
    return len(card) == 1024 and card[2] == 0x12 and all(crc16(card[a:b]) == word(card, b) for a, b in blocks)


def user_profile(card):
    """An XMP user profile in bytes 960 to 1023."""
    return any(card[960:1022]) and crc16(card[960:1022]) == word(card, 1022)


def allowed(n):
    y, m, d = n["date"]
    return (3200 <= n["speed"] <= 12800 and 20 <= n["ticks"][0] <= 98 and n["ticks"][0] % 2 == 0
            and all(1 <= t <= 255 for t in n["ticks"])
            and all(1000 <= n[k] <= 1500 and n[k] % 50 == 0 for k in ("vdd", "vddq"))
            and (n["date"] == (0, 0, 0) or (0 <= y <= 99 and 1 <= m <= 12 and 1 <= d <= 31))
            and len(n["by"]) <= BY and all(32 <= ord(c) <= 126 for c in n["by"]))


def agrees(card, n):
    """XMP and EXPO say the same as the profile, wherever they have it. At least one must have it."""
    found, second = False, n["second"]
    for there, volts, clock, times in (
            (card[640:643] == b"\x0c\x4a\x30", 705 + 64 * second, 709 + 64 * second, 717 + 64 * second),
            (card[832:836] == b"EXPO", 842 + 40 * second, 846 + 40 * second, 848 + 40 * second)):
        tick = word(card, clock)
        if not there or not tick:
            continue
        found = True
        if (volt(card[volts]), volt(card[volts + 1])) != (n["vdd"], n["vddq"]) or abs(2000000 // n["speed"] - tick) > 1:
            return False
        if any(abs(t * tick - word(card, times + 2 * i)) >= tick for i, t in enumerate(n["ticks"])):
            return False
    return found


def pack(n, area):
    y, m, d = (v // 10 * 16 + v % 10 for v in n["date"])
    b = b"OFP" + bytes([0x10 + n["source"] + 8 * n["second"]]) + n["speed"].to_bytes(2, "little") + bytes(n["ticks"])
    b += bytes([n["vdd"] // 10, n["vddq"] // 10, y, m, d]) + n["by"].ljust(BY).encode() + zlib.crc32(area).to_bytes(4, "little")
    return b + own_sum(b).to_bytes(2, "little")


def unpack(b):
    if b[:3] != b"OFP" or b[3] >> 4 != 1 or b[3] & 7 > 4 or own_sum(b) != word(b, 30) or any(x >> 4 > 9 or x & 15 > 9 for x in b[12:15]):
        return None
    if any(not 32 <= x <= 126 for x in b[15:26]):
        return None
    n = {"second": b[3] >> 3 & 1, "source": b[3] & 7, "speed": word(b, 4), "ticks": list(b[6:10]), "vdd": b[10] * 10, "vddq": b[11] * 10,
         "date": tuple((x >> 4) * 10 + (x & 15) for x in b[12:15]), "by": b[15:26].decode()}
    return n if allowed(n) else None


def look(card):
    """The state of the 32 bytes, and the profile if it is healthy."""
    if len(card) != 1024 or user_profile(card):
        return "taken", None
    b = card[AT:END]
    if not any(b):
        return "empty", None
    if sum(x == y for x, y in zip(b, b"OFP")) < 2:
        return "taken", None
    n = unpack(b)
    if n is None:
        return "damaged", None
    if int.from_bytes(b[26:30], "little") != zlib.crc32(card[640:960]):
        return "changed", n
    return ("right" if agrees(card, n) else "contradicts"), n


def put(card, n):
    """The card with the profile, or the reason why not."""
    if not healthy(card):
        return None, "card"
    if look(card)[0] == "taken":
        return None, "taken"
    if not allowed(n):
        return None, "value"
    if not agrees(card, n):
        return None, "contradicts"
    new = card[:AT] + pack(n, card[640:960]) + card[END:]
    return (None, "chance") if user_profile(new) else (new, None)


WHY = {"card": "this isn't a healthy DDR5 card of 1,024 bytes", "taken": "bytes 960 to 991 already hold something else",
       "value": "a value isn't allowed", "contradicts": "XMP or EXPO on this card says something else",
       "chance": "by chance, these bytes would also be an XMP user profile: another date or name helps"}
STATE = {"empty": "no OFP profile", "taken": "something else stands there", "damaged": "an OFP profile, but it is damaged",
         "changed": "the seal is broken: XMP or EXPO was changed after this profile was made",
         "contradicts": "the profile says something else than XMP or EXPO", "right": "an OFP profile, and the seal fits"}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="do", required=True)
    s.add_parser("look").add_argument("card")
    a = s.add_parser("put")
    a.add_argument("card")
    a.add_argument("out")
    a.add_argument("--speed", type=int, required=True)
    a.add_argument("--ticks", type=int, nargs=4, required=True, metavar=("CL", "TRCD", "TRP", "TRAS"))
    a.add_argument("--vdd", type=int, required=True)
    a.add_argument("--vddq", type=int)
    a.add_argument("--second", action="store_true", help="it describes profile 2")
    a.add_argument("--by", default="")
    a.add_argument("--date", type=datetime.date.fromisoformat)
    a.add_argument("--source", choices=SOURCES, default=SOURCES[0])
    o = p.parse_args()
    with open(o.card, "rb") as f:
        card = f.read(1025)
    if o.do == "look":
        if len(card) != 1024:
            print("refused: this file isn't a card, because it isn't 1,024 bytes long", file=sys.stderr)
            return 2
        state, n = look(card)
        print(STATE[state])
        if n:
            y, m, d = n["date"]
            print(f"profile {n['second'] + 1}: {n['speed']} MT/s, {'-'.join(map(str, n['ticks']))}, {n['vdd'] / 1000:.2f} V")
            print(f"by {n['by'].strip() or 'nobody named'}, {f'20{y:02}-{m:02}-{d:02}' if m else 'no date'}, source: {SOURCES[n['source']]}")
        return 0
    date = (o.date.year - 2000, o.date.month, o.date.day) if o.date else (0, 0, 0)
    n = {"second": int(o.second), "source": SOURCES.index(o.source), "speed": o.speed, "ticks": o.ticks, "vdd": o.vdd,
         "vddq": o.vdd if o.vddq is None else o.vddq, "date": date, "by": o.by}
    new, why = put(card, n)
    if new is None or (os.path.exists(o.out) and os.path.samefile(o.card, o.out)):
        print("refused: " + (WHY[why] if why else "the output is the same file as the input"), file=sys.stderr)
        return 2
    with open(o.out, "wb") as f:
        f.write(new)
    return 0


if __name__ == "__main__":
    sys.exit(main())
