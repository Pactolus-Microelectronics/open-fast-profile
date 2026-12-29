# The OFP profile on the card, draft 1

Status: draft for comments, December 2026. Editor: Mert Efe Şensoy, Pactolus Microelectronics.
It belongs to [`SPEC.md`](SPEC.md) 0.1 and uses its words. It changes nothing there: a tool that knows only
version 0.1 leaves these bytes alone. Where SPEC.md says that a tool changes nothing in bytes 960–1023, it means
its own `write`. Putting an OFP profile on a card is a step of its own.

## 1. Why

XMP and EXPO store the fast settings of a DDR5 stick for a computer. They don't store what a person asks:
Which speed is it? Who made this profile? Where do its numbers come from? Has something changed since then?
JEDEC, the memory standards body, describes only the first 640 bytes of a card, and we found no official public
description of the XMP and EXPO bytes behind them.

The OFP profile answers these questions in 32 bytes, and this page explains every one of them.

| | XMP 3.0 | EXPO | OFP |
| --- | --- | --- | --- |
| Speed | the length of a tick, 333 ps | the length of a tick, 333 ps | **6000 MT/s** |
| CL 38 | 12,654 ps | 12,654 ps | **38** |
| Name of the profile | 16 letters | no place | stays in XMP |
| Who made it, and when | no place | no place | **yes** |
| Where the numbers come from | no place | no place | **yes** |
| Notices a change in the *other* formats | no | no | **yes, with the seal** |
| Every byte explained in public | we found no official one | we found no official one | **yes, this page** |

**A computer doesn't start with an OFP profile.** Motherboards read XMP and EXPO. So an OFP profile always
stands next to at least one of them, says the same, and never replaces them.

## 2. The 32 bytes

They stand in bytes 960–991 of the card. The example is `examples/ddr5-6000-cl38.ofp.toml` on card A of the suite.

| Byte | Content | Example | In the example |
| --- | --- | --- | --- |
| 960–962 | the letters `OFP` | `4F 46 50` | |
| 963 | 16 for version 1 of these 32 bytes, plus where the numbers come from (section 3), plus 8 if this is about profile 2 | `11` | from the label, profile 1 |
| 964–965 | speed in MT/s, low byte first | `70 17` | 6000 |
| 966, 967, 968, 969 | CL, tRCD, tRP and tRAS in ticks | `26 26 26 4E` | 38, 38, 38, 78 |
| 970, 971 | VDD and VDDQ in steps of 10 mV | `7D 7D` | 125 = 1.25 V |
| 972, 973, 974 | year, month and day, to be read as they look in hexadecimal | `26 12 29` | 29 December 2026 |
| 975–985 | who made it, 11 letters, filled up with spaces | `4D 65 72 74 …` | Mert Efe |
| 986–989 | the seal: CRC-32 of bytes 640–959, low byte first | `6E 42 AB C2` | |
| 990, 991 | checksum: the CRC of SPEC.md, section 4.4, over bytes 960–989. Byte 990 is its low byte XOR the letter `O`, byte 991 its high byte XOR the letter `F` | `8C E9` | from `AFC3` |

All 32 bytes of the example:

```
4F 46 50 11 70 17 26 26 26 4E 7D 7D 26 12 29 4D 65 72 74 20 45 66 65 20 20 20 6E 42 AB C2 8C E9
```

CRC-32 is the one of ZIP and PNG. For the text `123456789` it is `0xCBF43926`.

The letters in the checksum have a reason. An XMP user profile has its place here too, and its checksum in bytes 1022 and
1023. A CRC often ends at 0 behind its own checksum. Without the letters, one OFP profile in 256 would therefore
also be a healthy XMP user profile, with rubbish in place of its voltages. With them that never happens if bytes 992–1023 are 0.

Bytes 992–1023 stay as they are. On three of the seven real cards that we looked at, all three from TEAMGROUP, the
maker had written something there. Bytes 960–991 were empty on all seven.

## 3. Values

| Value | Allowed |
| --- | --- |
| speed | 3200 to 12800 |
| CL | even, 20 to 98 |
| tRCD, tRP, tRAS | 1 to 255 |
| VDD, VDDQ | 1000 to 1500 mV, in steps of 50 |
| date | a year from 2000 to 2099, month 1 to 12, day 1 to 31, or three zeros if nobody said it |
| who | printable ASCII, at most 11 letters. `native.py` refuses a longer name |
| where from | 0 not stated, 1 `label`, 2 `report`, 3 `card`, 4 `measured`, as in `[evidence]` of SPEC.md |

## 4. It must not contradict XMP or EXPO

For each of the two formats that is on the card and has this profile (its tick isn't 0):

- The stored VDD and VDDQ, read as `floor(byte / 32) × 1000 + (byte mod 32) × 50` mV, are the same as in the OFP profile.
- `floor(2000000 / speed)` is the stored length of a tick, or 1 ps away from it.
- Each of the four timings, multiplied with the stored length of a tick, is less than one tick away from the stored timing.

At least one of the two formats *must* have the profile.

## 5. Writing

A tool *must* refuse, and change nothing, if

- SPEC.md, section 5, says that a tool must refuse to read the card. Three examples: one of the four checksums is wrong; one of
  the profiles asks for a voltage that SPEC.md doesn't allow, such as 2.00 V, also if the OFP profile describes the other one;
  an XMP profile 3 or an XMP user profile stands in the place of EXPO
- bytes 960–991 hold something else. Something else means: they aren't all 0, and fewer than two of the letters `OFP` stand in their place
- bytes 960–1023 are an XMP user profile (SPEC.md, section 5), before or after writing. After writing, only chance can do
  this, and only if the maker has written something behind the 32 bytes. Then another date or name helps
- a value isn't allowed, or contradicts XMP or EXPO

A tool that changes XMP or EXPO *should* write the OFP profile again, or set its 32 bytes to 0.

## 6. Reading

The first row that fits counts.

| What stands there | What a tool says |
| --- | --- |
| bytes 960–1023 are an XMP user profile, even if 960–991 are all 0 | not ours |
| 960–991 are all 0 | no OFP profile |
| something else (section 5) | not ours |
| a wrong letter, version, checksum or value | **damaged** |
| all right, but the seal doesn't fit | **changed**: XMP or EXPO isn't what it was when somebody made this profile |
| the seal fits, but section 4 doesn't hold | **contradicts** |
| all right | **right** |

This table doesn't check bytes 0–639, or if SPEC.md, section 5, refuses the card. So **right**
doesn't say that the card is healthy.

**The seal is not a lock.** It finds an accident, a wrong repair and a careless change. Everybody can calculate a new
one, so it proves nothing about a person who wants to cheat. The name is only what somebody typed.

After a repair, the seal says more than the checksums do: they fit if a block agrees with itself, and the seal
fits only if all 320 bytes are the old ones again, apart from a chance of about 1 in 4 billion.

## 7. Tools

[`native.py`](native.py) in Python, and the module `native` of the Rust crate. Neither of them talks to a memory stick.
`fast.bin` is the card that the commands in [`README.md`](README.md) make.

```
python native.py put fast.bin with-ofp.bin --speed 6000 --ticks 38 38 38 78 --vdd 1250 --by "Mert Efe" --date 2026-12-29 --source label
python native.py look with-ofp.bin
```

## 8. What we don't know

- How a computer behaves with these 32 bytes. An XMP reader should see a user profile with a wrong checksum there, and so an
  unused one, as on the three cards with data of the maker. **We haven't started a computer with such a card.**
- What our own tools miss: `native.py` and the Rust module check the four checksums, but not yet everything else that SPEC.md,
  section 5, refuses. So read the card with `ofp.py` first. If `ofp.py` refuses it, don't put an OFP profile on it.
- If other makers use bytes 960–991. We looked at seven cards of six products: two of them are the two sticks of one kit.
