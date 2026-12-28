#!/usr/bin/env python3
"""Open Fast Profile (OFP) 0.1: turn an OFP file into the XMP 3.0 and EXPO bytes of a DDR5 card, and back.

    python ofp.py write FILE CARD_IN CARD_OUT
    python ofp.py read CARD_IN FILE_OUT

Section numbers in the comments are those of the specification, SPEC.md.
SPDX-License-Identifier: Apache-2.0
"""
import itertools
import os
import re
import sys


# ---- Small helpers

def get16(data, at):
    return data[at] + 256 * data[at + 1]

def put16(data, at, value):
    data[at], data[at + 1] = value % 256, value // 256

def crc16(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = (crc << 1) ^ 0x1021 if crc & 0x8000 else crc << 1
        crc &= 0xFFFF
    return crc

def fail(line, message):
    raise ValueError(f"line {line}: {message}")


# ---- What a file may hold (sections 3.1 to 3.6)

def allows(allowed, value):
    """`allowed` is bool, a pattern for text, a set of numbers, or (set of numbers, shortest, longest) for a list."""
    if allowed is bool:
        return type(value) is bool
    if type(allowed) is str:
        return type(value) is str and re.fullmatch(allowed, value) is not None
    if type(allowed) is tuple:
        items, shortest, longest = allowed
        return type(value) is list and shortest <= len(value) <= longest and all(item in items for item in value)
    return type(value) is int and value in allowed

# These make the rule for a missing value, from the values above it (v), the card and the format.
def fixed(value):
    return lambda v, card, fmt: value

def from_card(at):
    return lambda v, card, fmt: get16(card, at)

def ticks(key):
    return lambda v, card, fmt: v[key] * v["tck_ps"]

CAS = range(20, 99, 2)
TICKS = range(1, 1000)
VOLTAGE = range(1000, 1501, 50)
EXACT = range(1, 65536)

PROFILE = {  # the table of section 3.2: key, allowed values, rule if missing
    "name": (".{0,16}", fixed("")),
    "speed": (range(3200, 12801), None),
    "cl": (CAS, None),
    "trcd": (TICKS, None),
    "trp": (TICKS, None),
    "tras": (TICKS, None),
    "vdd_mv": (VOLTAGE, None),
    "vddq_mv": (VOLTAGE, lambda v, card, fmt: v["vdd_mv"]),
    "vpp_mv": (range(1500, 2101, 50), fixed(1800)),
    "vmc_mv": (VOLTAGE, fixed(1100)),
    "tck_ps": (EXACT, lambda v, card, fmt: 2000000 // v["speed"]),
    "taa_ps": (EXACT, ticks("cl")),
    "trcd_ps": (EXACT, ticks("trcd")),
    "trp_ps": (EXACT, ticks("trp")),
    "tras_ps": (EXACT, ticks("tras")),
    "trc_ps": (EXACT, lambda v, card, fmt: v["tras_ps"] + v["trp_ps"]),
    "twr_ps": (EXACT, from_card(40)),
    "trfc1_ns": (EXACT, from_card(42)),
    "trfc2_ns": (EXACT, from_card(44)),
    "trfcsb_ns": (EXACT, from_card(46)),
    "fine": (bool, lambda v, card, fmt: fmt == "expo"),
    "trrd_l_ps": (EXACT, from_card(70)),
    "tccd_l_ps": (EXACT, from_card(73)),
    "tccd_l_wr_ps": (EXACT, from_card(76)),
    "tccd_l_wr2_ps": (EXACT, from_card(79)),
    "tfaw_ps": (EXACT, lambda v, card, fmt: card[84] * 2000000 // v["speed"]),
    "tccd_l_wtr_ps": (EXACT, from_card(85)),
    "tccd_s_wtr_ps": (EXACT, from_card(88)),
    "trtp_ps": (EXACT, from_card(91)),
    "cl_list": ((CAS, 1, 64), lambda v, card, fmt: [v["cl"]]),
    "command_rate": (range(4), fixed(2)),
    "boost": (range(256), fixed(0)),
}
XMP_ONLY = ("name", "vmc_mv", "cl_list", "command_rate", "boost")
TABLES = {
    "top": {"ofp": r"0\.1", "formats": r"xmp\+expo|xmp|expo"},
    "[[profile]]": {key: allowed for key, (allowed, _) in PROFILE.items()},
    "[profile.xmp]": {"skip": bool, **{key: allowed for key, (allowed, _) in PROFILE.items() if key != "name"}},
    "[profile.expo]": {"skip": bool, **{key: allowed for key, (allowed, _) in PROFILE.items() if key not in XMP_ONLY}},
    "[xmp]": {"pmic": (range(256), 2, 2), "pad": {0, 32}},
    "[expo]": {"revision": "[0-9][.][0-9]"},
    "[[unknown]]": {"at": range(640, 960), "bytes": (range(256), 1, 64)},
    "[evidence]": {"kind": "label|report|card|measured", "by": ".*", "date": ".*", "source": ".*", "note": ".*"},
}
REQUIRED = {"[[unknown]]": ("at", "bytes"), "[evidence]": ("kind",)}


# ---- Where things are on the card (section 4)

BLOCKS = ((640, 702), (704, 766), (768, 830), (832, 958))  # first byte, checksum
CHECKSUMS = {at + i for _, at in BLOCKS for i in (0, 1)}
XMP, EXPO = 640, 832
PROFILES_AT = {"xmp": (704, 768), "expo": (842, 882)}
SIZE = {"xmp": 62, "expo": 40}  # of a profile, without its checksum
LETTERS = {"xmp": (XMP, b"\x0C\x4A\x30"), "expo": (EXPO, b"EXPO")}

def positions(first, step, keys):
    return {key: first + step * i for i, key in enumerate(keys.split())}

NINE = "taa_ps trcd_ps trp_ps tras_ps trc_ps twr_ps trfc1_ns trfc2_ns trfcsb_ns"
VOLTAGES_AT = {"xmp": {"vpp_mv": 0, "vdd_mv": 1, "vddq_mv": 2, "vmc_mv": 4},
               "expo": {"vdd_mv": 0, "vddq_mv": 1, "vpp_mv": 2}}
VOLTAGE_BYTES = {start + at for fmt in SIZE for start in PROFILES_AT[fmt] for at in VOLTAGES_AT[fmt].values()}
NUMBERS_AT = {"xmp": {"tck_ps": 5, **positions(13, 2, NINE)}, "expo": {"tck_ps": 4, **positions(6, 2, NINE)}}
CLOCK_BYTES = {start + NUMBERS_AT[fmt]["tck_ps"] + i for fmt in SIZE for start in PROFILES_AT[fmt] for i in (0, 1)}
LETTER_BYTES = {start + i for start, letters in LETTERS.values() for i in range(len(letters))}
USER_VOLTAGES = {896 + at for at in VOLTAGES_AT["xmp"].values()}  # of a user profile, for which OFP has no keys
FINE_AT = {"xmp": positions(31, 3, "trrd_l_ps tccd_l_wr_ps tccd_l_wr2_ps tccd_l_wtr_ps "
                                   "tccd_s_wtr_ps tccd_l_ps trtp_ps tfaw_ps"),
           "expo": positions(24, 2, "trrd_l_ps tccd_l_ps tccd_l_wr_ps tccd_l_wr2_ps "
                                    "tfaw_ps tccd_l_wtr_ps tccd_s_wtr_ps trtp_ps")}
COPIED = {"trrd_l_ps": 72, "tccd_l_wr_ps": 78, "tccd_l_wr2_ps": 81, "tccd_l_wtr_ps": 87, "tccd_s_wtr_ps": 90,
          "tccd_l_ps": 75, "trtp_ps": 93, "tfaw_ps": 84}  # the card byte that XMP stores behind each number

def check_card(card):
    if len(card) != 1024:
        raise ValueError(f"the card has {len(card)} bytes, not 1024")
    if card[2] != 0x12:
        raise ValueError(f"byte 2 of the card is 0x{card[2]:02X}, not 0x12 (DDR5)")
    if crc16(card[:510]) != get16(card, 510):
        raise ValueError("the base checksum of the card (bytes 510 and 511) is wrong")


# ---- What an [[unknown]] must leave alone (section 3.5)

def written_in(file, fmt):
    """Which profiles the file writes in this format: 0 is profile 1, and 1 is profile 2 (section 3.3)."""
    if fmt not in file["top"].get("formats", "xmp+expo").split("+"):
        return []
    return [index for index, profile in enumerate(file["profiles"]) if not profile.get(f"[profile.{fmt}]", {}).get("skip")]

def forbidden(file, at, value):
    """Say why no [[unknown]] of this file may give this value to byte `at`. None means that it may."""
    if at > 959:
        return "is behind the profile area"
    if at in CHECKSUMS:
        return "is a checksum"
    if at in VOLTAGE_BYTES:
        return "is a voltage"
    if at in CLOCK_BYTES:
        return "belongs to a clock, `tck_ps`"
    if at in LETTER_BYTES:
        return "belongs to the letters of a format"
    if at >= EXPO and not written_in(file, "expo"):
        return "belongs to another XMP profile when EXPO isn't there"
    if at in USER_VOLTAGES and 1 not in written_in(file, "expo"):
        return "is a voltage of an XMP user profile when EXPO has no profile 2"
    if at == XMP + 3 and value & 4:
        return "says with this value that XMP profile 3 exists"
    return None


# ---- Reading the text of a file (section 3)

NUMBER = r"(?:0x[0-9A-Fa-f]+|0|[1-9][0-9]{0,9})"
VALUE = rf'{NUMBER}|"[ !#-\[\]-~]*"|true|false|\[[ \t]*{NUMBER}(?:[ \t]*,[ \t]*{NUMBER})*[ \t]*\]'
LINE = re.compile(r"(?:(?P<table>\[[A-Za-z0-9_.-]+\]|\[\[[A-Za-z0-9_.-]+\]\])"
                  rf"|(?P<key>[A-Za-z0-9_-]+)[ \t]*=[ \t]*(?P<value>{VALUE}))?"
                  r"[ \t]*(?:#[^\x00-\x08\x0A-\x1F\x7F]*)?")

def parse_value(source):
    if source in ("true", "false"):
        return source == "true"
    if source[0] == '"':
        return source[1:-1]
    if source[0] == "[":
        return [int(item, 0) for item in re.findall(NUMBER, source)]
    return int(source, 0)

def parse(source):
    """Return {"top": table, "profiles": [{header: table}], "unknown": [table], "[xmp]": table, ...}."""
    file = {"top": {}, "profiles": [], "unknown": []}
    header, table, opened = "top", file["top"], []
    for line, content in enumerate(source.replace("\r\n", "\n").split("\n"), 1):
        match = LINE.fullmatch(content.lstrip(" \t"))
        if not match:
            fail(line, "this isn't one of the forms that OFP allows")
        key = match["key"]
        if (match["table"] or key) and not file["top"] and key != "ofp":
            fail(line, "the first key of the file must be `ofp`")
        if match["table"]:
            header, table = match["table"], {}
            opened.append((header, line, table))
            if header not in TABLES:
                fail(line, f"unknown table {header}")
            if header == "[[profile]]":
                file["profiles"].append({"line": line, header: table})
                if len(file["profiles"]) > 2:
                    fail(line, "more than two profiles")
            elif header == "[[unknown]]":
                file["unknown"].append(table)
            else:
                if header.startswith("[profile.") and not file["profiles"]:
                    fail(line, f"{header} stands before the first [[profile]]")
                owner = file["profiles"][-1] if header.startswith("[profile.") else file
                if header in owner:
                    fail(line, f"{header} appears twice")
                owner[header] = table
        elif key:
            if key not in TABLES[header]:
                fail(line, f"unknown key `{key}`")
            if key in table:
                fail(line, f"`{key}` appears twice")
            table[key] = parse_value(match["value"])
            if not allows(TABLES[header][key], table[key]):
                fail(line, f"{match['value']} isn't allowed for `{key}`")
    if not file["profiles"]:
        raise ValueError("the file has no [[profile]]" if file["top"] else "the file has no `ofp` key")
    for header, line, table in opened:
        for key in REQUIRED.get(header, ()):
            if key not in table:
                fail(line, f"{header} needs `{key}`")
        if header == "[[unknown]]":
            for at, value in enumerate(table["bytes"], table["at"]):
                if why := forbidden(file, at, value):
                    fail(line, f"[[unknown]] must not write byte {at}, which {why}")
    return file

def all_values(profile, card, fmt):
    """Every value of a profile for one format (section 3.3)."""
    given = {**profile["[[profile]]"], **profile.get(f"[profile.{fmt}]", {})}
    values = {}
    for key, (allowed, rule) in PROFILE.items():
        if key not in given and rule is None:
            fail(profile["line"], f"this profile has no `{key}` for {fmt.upper()}")
        values[key] = given[key] if key in given else rule(values, card, fmt)
    for key in [*NUMBERS_AT[fmt], *(FINE_AT[fmt] if values["fine"] else ())]:
        if values[key] > 65535:
            fail(profile["line"], f"`{key}` works out to {values[key]} for {fmt.upper()}, more than 65535")
    return values


# ---- Writing a card (section 4)

def profile_bytes(values, card, fmt):
    block = bytearray(SIZE[fmt])
    for key, at in VOLTAGES_AT[fmt].items():
        block[at] = values[key] // 1000 * 32 + values[key] % 1000 // 50
    for key, at in NUMBERS_AT[fmt].items():
        put16(block, at, values[key])
    if values["fine"]:
        for key, at in FINE_AT[fmt].items():
            put16(block, at, values[key])
            if fmt == "xmp":
                block[at + 2] = card[COPIED[key]]
    if fmt == "xmp":
        block[7:12] = sum(1 << (cas - 20) // 2 for cas in set(values["cl_list"])).to_bytes(5, "little")
        block[59], block[60] = values["boost"], values["command_rate"]
    return block

def check_finished(card):
    """Refuse a card with EXPO that would also hold an XMP profile (section 3.5)."""
    if card[EXPO:EXPO + 4] != b"EXPO":
        return
    for start, name in ((832, "XMP profile 3"), (896, "an XMP user profile")):
        checksum = start + 62
        if any(card[start:checksum]) and crc16(card[start:checksum]) == get16(card, checksum):
            raise ValueError(f"with EXPO, bytes {start} to {checksum + 1} would also be {name} (see section 3.5 of SPEC.md)")

def write_card(source, card):
    """Return the whole new card. Raise ValueError if the file or the card is refused."""
    new = unchecked_card(source, card)
    check_finished(new)
    return new

def unchecked_card(source, card):
    """The same without the last check. A reader needs it for a card that isn't finished yet."""
    file = parse(source)
    check_card(card)
    new = bytearray(card)
    new[640:960] = bytes(320)
    for fmt in file["top"].get("formats", "xmp+expo").split("+"):
        written = {index: all_values(file["profiles"][index], card, fmt) for index in written_in(file, fmt)}
        if not written:
            raise ValueError(f"every profile is skipped in {fmt.upper()}")
        for index, values in written.items():
            at = PROFILES_AT[fmt][index]
            new[at:at + SIZE[fmt]] = profile_bytes(values, card, fmt)
        if fmt == "xmp":
            table = file.get("[xmp]", {})
            pmic, pad = table.get("pmic", card[198:200]), bytes([table.get("pad", 32)])
            new[XMP:XMP + 10] = bytes([0x0C, 0x4A, 0x30, sum(1 << index for index in written), 0, *pmic, 1, 3, 0x12])
            names = [written[index]["name"].encode() if index in written else b"" for index in range(3)]
            new[XMP + 14:XMP + 62] = b"".join(name.ljust(16, pad) for name in names)
        else:
            revision = file.get("[expo]", {}).get("revision", "1.0")
            profiles = sum(3 << 4 * index for index in written)
            fine = sum(1 << 4 * index for index, values in written.items() if values["fine"])
            new[EXPO:EXPO + 7] = b"EXPO" + bytes([int(revision[0]) * 16 + int(revision[2]), profiles, fine])
    for table in file["unknown"]:
        new[table["at"]:table["at"] + len(table["bytes"])] = bytes(table["bytes"])
    for start, checksum in BLOCKS:
        put16(new, checksum, crc16(new[start:checksum]))
    return bytes(new)


# ---- Reading a card (section 5)

def nearest(value, allowed):
    return min(allowed, key=lambda candidate: abs(candidate - value))

def stored_values(block, fmt, fine):
    """What the bytes of one profile say, without the values that no key can express."""
    values = {key: (block[at] >> 5) * 1000 + (block[at] & 31) * 50 for key, at in VOLTAGES_AT[fmt].items()}
    values.update((key, get16(block, at)) for key, at in NUMBERS_AT[fmt].items())
    values["fine"] = fine
    if fine:
        values.update((key, get16(block, at)) for key, at in FINE_AT[fmt].items())
    if fmt == "xmp":
        values["cl_list"] = [cas for bit, cas in enumerate(CAS) if block[7 + bit // 8] >> bit % 8 & 1]
        values["boost"], values["command_rate"] = block[59], block[60]
    for key in VOLTAGES_AT[fmt]:
        if not allows(PROFILE[key][0], values[key]):
            raise ValueError(f"the card holds a voltage that OFP doesn't allow: {key} = {values[key]} for {fmt.upper()}")
    values = {key: value for key, value in values.items() if allows(PROFILE[key][0], value)}
    # The other required keys aren't on the card. Take round numbers that fit the exact ones.
    tck = values.get("tck_ps", 625)
    values["speed"] = min(range(3200, 12801, 100), key=lambda s: (2000000 // s != tck, abs(2000000 / tck - s)))
    values["cl"] = nearest(values.get("taa_ps", 0) / tck, CAS)
    for key in ("trcd", "trp", "tras"):
        values[key] = nearest(values.get(key + "_ps", 0) / tck, TICKS)
    return values

def has_profile(card, fmt, index):
    at, letters = LETTERS[fmt]
    return card[at:at + len(letters)] == letters and any(card[PROFILES_AT[fmt][index] + NUMBERS_AT[fmt]["tck_ps"]:][:2])

def describe_profile(card, formats, index, name, fine):
    """Return the tables of one profile as text, without what the rules already give. `fine` is for each format."""
    blocks = {fmt: card[PROFILES_AT[fmt][index]:][:SIZE[fmt]] for fmt in formats if has_profile(card, fmt, index)}
    values, needed, matters = {}, {}, {}
    for fmt, block in blocks.items():
        stored = {**stored_values(block, fmt, fine[fmt]), **({"name": name} if fmt == "xmp" else {})}
        values[fmt], needed[fmt] = {}, []
        for key, (allowed, rule) in PROFILE.items():
            default = rule and rule(values[fmt], card, fmt)
            value = stored.get(key, default)
            values[fmt][key] = min(value, 65535) if allowed is EXACT else value  # a rule can give too much
            if values[fmt][key] != default:
                needed[fmt].append(key)
        unused = [*(() if stored["fine"] else FINE_AT[fmt]), *(XMP_ONLY if fmt == "expo" else ())]
        matters[fmt] = set(PROFILE) - set(unused)
    tables = {"[[profile]]": {}, "[profile.xmp]": {}, "[profile.expo]": {}}
    for fmt in needed:
        for key in needed[fmt]:
            value = values[fmt][key]
            shared = all(values[other][key] == value for other in values if key in matters[other])
            tables["[[profile]]" if shared else f"[profile.{fmt}]"][key] = value
    for fmt in set(formats) - set(blocks):
        tables[f"[profile.{fmt}]"]["skip"] = True
    return "".join(show(header, table) for header, table in tables.items() if table or header == "[[profile]]")

def show(header, table):
    lines = ["", header]
    for key, value in table.items():
        if type(value) is list:
            value = "[" + ", ".join(str(n) if key == "cl_list" else f"0x{n:02X}" for n in value) + "]"
        elif type(value) is str:
            value = f'"{value}"'
        lines.append(f"{key} = {str(value).lower() if type(value) is bool else value}")
    return "\n".join(lines) + "\n"

def describe(card, formats, count, pad, fine):
    """Describe the card with `count` profiles. Return the number of unknown bytes and the file."""
    source = 'ofp = "0.1"\n' + (f'formats = "{formats[0]}"\n' if len(formats) == 1 else "")
    for index in range(count):
        name = card[XMP + 14 + 16 * index:][:16].rstrip(bytes([pad]))
        name = re.sub(rb'[^ !#-\[\]-~]', b"?", re.sub(rb'[^ !#-\[\]-~]+\Z', b"", name)).decode()
        source += describe_profile(card, formats, index, name, fine[index])
    pmic, revision = card[XMP + 5:XMP + 7], f"{card[EXPO + 4]:02X}"
    xmp = {**({"pmic": list(pmic)} if pmic != card[198:200] else {}), **({"pad": pad} if pad != 32 else {})}
    if "xmp" in formats and xmp:
        source += show("[xmp]", xmp)
    if "expo" in formats and revision != "10" and revision.isdigit():
        source += show("[expo]", {"revision": f"{revision[0]}.{revision[1]}"})
    # Whatever this file doesn't give back becomes [[unknown]].
    written = unchecked_card(source, card)
    differs = bytes(written[at] != card[at] and at not in CHECKSUMS for at in range(640, 960))
    file = parse(source)
    for at in range(640, 960):
        if differs[at - 640] and (why := forbidden(file, at, card[at])):
            raise ValueError(f"no key describes byte {at} of the card, which {why}")
    for run in re.finditer(b"\x01{1,64}", differs):
        at = 640 + run.start()
        source += show("[[unknown]]", {"at": at, "bytes": list(card[at:640 + run.end()])})
    return sum(differs), source

def read_card(card):
    """Return an OFP file that gives the same card again. Raise ValueError if the card is refused."""
    check_card(card)
    for start, checksum in BLOCKS:
        if crc16(card[start:checksum]) != get16(card, checksum):
            raise ValueError(f"the checksum of bytes {start} to {checksum - 1} is wrong")
    formats = [fmt for fmt in SIZE if has_profile(card, fmt, 0) or has_profile(card, fmt, 1)]
    if not formats:
        raise ValueError("the card has no XMP profile and no EXPO profile")
    check_finished(card)
    count = 2 if any(has_profile(card, fmt, 1) for fmt in formats) else 1
    # `pad` and each `fine` are true or false because that leaves fewer unknown bytes. So try them all.
    choices = [dict(zip(SIZE, pair)) for pair in itertools.product((False, True), repeat=2)]
    drafts = [describe(card, formats, count, pad, fine)
              for pad in (32, 0) for fine in itertools.product(choices, repeat=count)]
    return min(drafts, key=lambda draft: draft[0])[1]

def has_second_user_profile(card):
    """Bytes 960 to 1023 stand behind the profile area, so no file can say what they hold (section 5)."""
    return any(card[960:1022]) and crc16(card[960:1022]) == get16(card, 1022)


def same_file(one, other):
    """Compares the files and not the names. A file that isn't there is no other file."""
    try:
        return os.path.samefile(one, other)
    except OSError:
        return False

def main(args):
    try:
        if (len(args), args[:1]) not in ((4, ["write"]), (3, ["read"])):
            raise ValueError("usage: ofp.py write FILE CARD_IN CARD_OUT | ofp.py read CARD_IN FILE_OUT")
        if any(same_file(path, args[-1]) for path in args[1:-1]):
            raise ValueError(f"{args[-1]} is also an input, and it could be the only copy. Choose another name for the output")
        with open(args[-2], "rb") as file:
            card = file.read()
        if args[0] == "write":
            with open(args[1], "rb") as file:
                result = write_card(file.read().decode("utf-8"), card)
        else:
            result = read_card(card).encode()
        with open(args[-1], "wb") as out:
            out.write(result)
        if args[0] == "read" and has_second_user_profile(card):
            print("ofp: bytes 960 to 1023 of this card hold an XMP user profile. The file doesn't show it", file=sys.stderr)
    except (ValueError, OSError) as error:
        print(f"ofp: {error}", file=sys.stderr)
        return 2
    return 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
