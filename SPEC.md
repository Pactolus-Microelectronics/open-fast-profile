# Open Fast Profile (OFP), version 0.1

Status: draft for comments, December 2026. Editor: Mert Efe Şensoy, Pactolus Microelectronics.

## 1. What it is

A DDR5 memory module can store settings that make it run faster than the basic standard. There are
two formats for them, Intel XMP 3.0 and AMD EXPO. We found no official public description of the
bytes of either one.

OFP is a small text file that describes the same settings in plain words and numbers. This document
says exactly how a tool turns that file into the bytes of **both** formats, and how it turns the
bytes back into a file. Motherboards don't need to change: they read the XMP and EXPO bytes as usual.
We haven't started a computer with a card made this way yet.

The words *must* and *must not* mark rules. Everything else explains.

## 2. Words used here

- **Card**: the 1,024 bytes of a DDR5 SPD, the "ID card" of a module. Bytes are counted from 0.
- **Public part**: bytes 0–639 of the card. JEDEC, the memory standards body, describes them.
- **Profile area**: bytes 640–959 of the card. XMP is in 640–831 and EXPO is in 832–959.
- **Tick**: one clock cycle of the memory.
- **ps, ns, mV**: picoseconds, nanoseconds, millivolts.
- **16-bit number**: stored in two bytes, low byte first.
- `floor(x)`: x rounded down to a whole number, once, at the end. All arithmetic here uses whole numbers.

## 3. The file

An OFP file is a small subset of [TOML 1.0](https://toml.io/en/v1.0.0), so any TOML library can read
it. A tool *must* still refuse every form that isn't listed here. The recommended file ending is
`.ofp.toml`. A file uses only these forms, one item per line:

```toml
# a comment, up to the end of the line
key = 6000            # a whole number, decimal or hexadecimal (0x1F), 0 to 4294967295, no larger
key = "text"          # printable ASCII, without " and \
key = true            # or false
key = [1, 2, 0x1F]    # a list of whole numbers on one line, 1 to 64 of them
[table]
[[repeated table]]
```

- The file is UTF-8 without a byte order mark. Lines end with LF or CR LF; the last
  line may also end with the file.
- Empty lines, and lines with only spaces and tabs, are fine. Spaces and tabs may stand at both ends of a line, around `=`, and around the
  brackets and commas of a list, but not inside a table header.
- A comment may follow any item and may hold any text, but no control character except the tab. Control characters
  are U+0000 to U+001F and U+007F, as in TOML. Everything outside a comment is ASCII.
- Numbers have no sign and no `_`. A decimal number has no leading zeros; after `0x` they are allowed.
  `0x` is lower case; its digits can be either. No comma stands after the last number of a list.
- This document sets no limit for the length of a file. A tool with little memory may refuse a long file, and must
  say so.

A complete file can be this short:

```toml
ofp = "0.1"

[[profile]]
name = "MY-6000-CL38"
speed = 6000
cl = 38
trcd = 38
trp = 38
tras = 78
vdd_mv = 1250
```

### 3.1 Top of the file

| Key | Meaning | If missing |
| --- | --- | --- |
| `ofp` | version of this document, `"0.1"`. Only comments and empty lines may stand before it | the file is refused |
| `formats` | `"xmp+expo"`, `"xmp"` or `"expo"` | `"xmp+expo"` |

### 3.2 `[[profile]]`

One or two of them. The first one is profile 1 in both formats, the second one is profile 2.

| Key | Meaning | Allowed | If missing |
| --- | --- | --- | --- |
| `name` | name of the profile, stored in XMP only | 0 to 16 characters | empty |
| `speed` | data rate in MT/s | 3200 to 12800 | refused |
| `cl` | CAS latency in ticks | even, 20 to 98 | refused |
| `trcd`, `trp`, `tras` | timings in ticks | 1 to 999 | refused |
| `vdd_mv` | memory voltage | 1000 to 1500, in steps of 50 | refused |
| `vddq_mv` | output voltage | same as `vdd_mv` | the value of `vdd_mv` |
| `vpp_mv` | pump voltage | 1500 to 2100, in steps of 50 | 1800 |
| `vmc_mv` | memory controller voltage, XMP only | 1000 to 1500, in steps of 50 | 1100 |
| `tck_ps` | length of one tick | 1 to 65535 | `floor(2000000 / speed)` |
| `taa_ps`, `trcd_ps`, `trp_ps`, `tras_ps` | exact timings | 1 to 65535 | `cl`, `trcd`, `trp`, `tras` × `tck_ps` |
| `trc_ps` | exact timing | 1 to 65535 | `tras_ps` + `trp_ps` |
| `twr_ps` | exact timing | 1 to 65535 | from the card, byte 40 |
| `trfc1_ns`, `trfc2_ns`, `trfcsb_ns` | refresh timings | 1 to 65535 | from the card, bytes 42, 44, 46 |
| `fine` | write the eight finer timings? | true or false | false for XMP, true for EXPO |
| `trrd_l_ps`, `tccd_l_ps`, `tccd_l_wr_ps`, `tccd_l_wr2_ps` | finer timings | 1 to 65535 | from the card, bytes 70, 73, 76, 79 |
| `tfaw_ps` | finer timing | 1 to 65535 | `floor(card byte 84 × 2000000 / speed)` |
| `tccd_l_wtr_ps`, `tccd_s_wtr_ps`, `trtp_ps` | finer timings | 1 to 65535 | from the card, bytes 85, 88, 91 |
| `cl_list` | all CAS latencies that the profile supports, XMP only | list of even numbers, 20 to 98 | only `cl` |
| `command_rate` | command rate in ticks, XMP only | 0 to 3 | 2 |
| `boost` | position 59 of an XMP profile (section 4.2), a set of switches, XMP only | 0 to 255 | 0 |

"From the card, byte 40" means the 16-bit number in bytes 40 and 41 of the public part. Only the rule
for `tfaw_ps` uses a single byte, byte 84; it multiplies first and divides once.

- An exact value always wins over ticks. `trcd_ps` wins over `trcd`, for example. The ticks are still
  required.
- `cl_list` can be in any order, and a repeated number counts once. It doesn't have to contain `cl`.
- Spaces at the end of a name are part of the name. A reader can only find them again if `pad` is 0.
- A value that comes from the card, or from a rule, may be 0, but not more than 65535.

Because some values come from the card, a short file describes a profile **for modules with the same
public part**. To share a profile for other modules, write all the values out.

### 3.3 `[profile.xmp]` and `[profile.expo]`

Some makers write slightly different numbers in the two formats. These two tables hold a value for
one format only. They belong to the last `[[profile]]` above them, and each may appear once per
profile. They take the same keys as `[[profile]]`, except `name`. `[profile.expo]` also doesn't take
the keys that are marked "XMP only".

To find a value for a format, a tool looks in that format's table first, then in `[[profile]]`, then
uses the rule in the last column above, worked out with the values of the same format. Each key is
looked up on its own: `trcd_ps` in `[[profile]]` also wins over `trcd` in `[profile.expo]`.

These two tables take one more key:

| Key | Meaning | If missing |
| --- | --- | --- |
| `skip` | true leaves this profile out of this format | false |

In every format that a file asks for, at least one profile must be left.

**A value matters only where it is written.** A missing required key, or a timing that a rule works out
too large, is no reason to refuse the file if its format isn't asked for, if its profile is skipped, or if `fine` is
false for it. But every value that stands in the file must be allowed, wherever it stands.

### 3.4 `[xmp]` and `[expo]`

| Table | Key | Meaning | If missing |
| --- | --- | --- | --- |
| `[xmp]` | `pmic` | list of exactly two bytes, the maker of the power chip | card bytes 198 and 199 |
| `[xmp]` | `pad` | byte that fills the empty rest of the three names, 0 or 32 | 32 (a space) |
| `[expo]` | `revision` | format revision, one digit, a dot, one digit | `"1.0"` |

Each table may appear once, also in a file that doesn't ask for its format. Then it has no effect.

### 3.5 `[[unknown]]`

Nobody has explained every byte in public. A file states openly which bytes it carries without
knowing their meaning:

```toml
[[unknown]]
at = 839        # position on the card, 640 to 959
bytes = [0x01]  # 1 to 64 bytes, starting there
```

These bytes are written after all others except the checksums, in the order of the file. They must stay
inside 640–959. An `[[unknown]]` *must not* touch the bytes in this table, whatever value it gives them:

| Bytes | What they are | Forbidden |
| --- | --- | --- |
| 702, 703, 766, 767, 830, 831, 958, 959 | checksums | always |
| 704, 705, 706, 708, 768, 769, 770, 772, 842, 843, 844, 882, 883, 884 | voltages | always |
| 709, 710, 773, 774, 846, 847, 886, 887 | clocks, which have the key `tck_ps` | always |
| 640, 641, 642, 832, 833, 834, 835 | the letters of a format | always |
| 832–959 | without EXPO, the place of XMP profile 3 and the first user profile | if `formats` doesn't ask for EXPO |
| 896, 897, 898, 900 | voltages of an XMP user profile | if the file doesn't write profile 2 in EXPO |

It also *must not* give byte 643 a value with bit 2 set (the bit worth 4), because that says that XMP
profile 3 exists. Each `[[unknown]]` must follow these rules by itself: a later one that writes the same
byte again doesn't repair it. The last row of the table can only be checked at the end of the file: the second
`[[profile]]`, or its `skip`, may stand behind the `[[unknown]]`.

**The bytes of EXPO must not also be an XMP profile.** Bytes 832–959 belong to EXPO, but XMP keeps its
profile 3 and its first user profile in the same place. So when the card holds EXPO (832–835 are its letters),
a tool *must* refuse to write or read it if

- bytes 894 and 895 are the right checksum (section 4.4) of bytes 832–893, because this would also be XMP
  profile 3, or
- bytes 896–957 aren't all 0, and bytes 958 and 959 are their right checksum, because this would also be an
  XMP user profile.

For this rule only the finished card counts, with every `[[unknown]]` and all checksums in it. Chance alone
does this to about one file in 30,000 with two profiles in EXPO, and to one in 65,000 with one. Then another
value for `tras_ps` in `[profile.expo]` almost always helps, for example 1 more.

A tool refuses exactly what the table, the sentence about byte 643 and these two points name. That is no promise that a
file shows every voltage of a card: a byte that nobody has explained yet can stand in an `[[unknown]]` too.

An `[[unknown]]` also keeps OFP useful when a format gets new fields. A new field is first *unknown*, and gets a
name in a later version of this document.

### 3.6 `[evidence]`

Optional, at most once. It says where the numbers come from. It never changes a byte.

| Key | Meaning |
| --- | --- |
| `kind` | must be present: `"label"` (the box), `"report"` (a maker's public report), `"card"` (read from a module) or `"measured"` (tested) |
| `by`, `date`, `source`, `note` | any text of the form in section 3, so printable ASCII. Other letters can stand in a comment |

## 4. Writing a card

Input: an OFP file and a card. The tool *must* refuse a card that isn't 1,024 bytes long, whose byte 2
isn't `0x12` (DDR5), or whose base checksum is wrong. The base checksum is the CRC of section 4.4 over
bytes 0–509, stored in bytes 510 and 511.

The tool sets bytes 640–959 to zero, whatever was there before, writes the formats that the file asks
for, and changes nothing else on the card. If it refuses a file, it changes nothing at all.

In the tables below, positions are counted from the start of each block.

### 4.1 One byte for a voltage

`floor(mV / 1000) × 32 + floor((mV mod 1000) / 50)`. So 1,250 mV is `0x25`.

### 4.2 XMP 3.0

**Header, 64 bytes, from byte 640**

| Position | Content |
| --- | --- |
| 0–2 | `0C 4A 30` |
| 3 | 1 if profile 1 is written, plus 2 if profile 2 is written |
| 4 | 0 |
| 5–6 | `pmic` |
| 7–9 | `01 03 12`. Meaning not confirmed; other values exist |
| 10–13 | 0 |
| 14–29, 30–45, 46–61 | names of profiles 1, 2 and 3, filled up with `pad`. The third name, and the name of a profile that isn't written, is only `pad` |
| 62–63 | checksum |

**Profile, 64 bytes, from byte 704 (profile 1) and 768 (profile 2)**

| Position | Content |
| --- | --- |
| 0, 1, 2 | voltages `vpp_mv`, `vdd_mv`, `vddq_mv` |
| 3 | 0 |
| 4 | voltage `vmc_mv` |
| 5–6 | `tck_ps` |
| 7–11 | `cl_list` as 40 bits: a CAS latency c sets bit (c − 20) / 2, where bit 0 is the lowest bit of position 7 |
| 12 | 0 |
| 13–30 | nine 16-bit numbers: `taa_ps`, `trcd_ps`, `trp_ps`, `tras_ps`, `trc_ps`, `twr_ps`, `trfc1_ns`, `trfc2_ns`, `trfcsb_ns` |
| 31–54 | if `fine` is true, eight groups of three bytes: a 16-bit number and one byte copied from the card |
| 55–58 | 0 |
| 59 | `boost` |
| 60 | `command_rate` |
| 61 | 0 |
| 62–63 | checksum |

The eight groups at 31–54, each with the card byte that is copied: `trrd_l_ps` (72), `tccd_l_wr_ps`
(78), `tccd_l_wr2_ps` (81), `tccd_l_wtr_ps` (87), `tccd_s_wtr_ps` (90), `tccd_l_ps` (75), `trtp_ps`
(93), `tfaw_ps` (84). If `fine` is false, all 24 bytes are 0.

The bytes of a profile that isn't written stay 0. The same is true in EXPO.

### 4.3 EXPO

**One block of 128 bytes, from byte 832**

| Position | Content |
| --- | --- |
| 0–3 | the letters `EXPO` |
| 4 | `revision`: first digit × 16 + second digit |
| 5 | `0x03` if profile 1 is written, plus `0x30` if profile 2 is written |
| 6 | 1 if profile 1 is written with `fine`, plus 16 if profile 2 is |
| 7–9 | 0 |
| 10–49 | profile 1 |
| 50–89 | profile 2 |
| 90–125 | 0 |
| 126–127 | checksum |

**Profile, 40 bytes**

| Position | Content |
| --- | --- |
| 0, 1, 2 | voltages `vdd_mv`, `vddq_mv`, `vpp_mv` |
| 3 | 0 |
| 4–5 | `tck_ps` |
| 6–23 | the same nine numbers as in XMP, in the same order |
| 24–39 | if `fine` is true, eight 16-bit numbers: `trrd_l_ps`, `tccd_l_ps`, `tccd_l_wr_ps`, `tccd_l_wr2_ps`, `tfaw_ps`, `tccd_l_wtr_ps`, `tccd_s_wtr_ps`, `trtp_ps`; otherwise 0 |

### 4.4 Checksums

A CRC with 16 bits: polynomial `0x1021`, start value 0, no reflection, no final change (often called
CRC-16/XMODEM). The result is a 16-bit number, low byte first. For the text `123456789` it is `0x31C3`.

| Block | Bytes covered | Stored in |
| --- | --- | --- |
| XMP header | 640–701 | 702–703 |
| XMP profile 1 | 704–765 | 766–767 |
| XMP profile 2 | 768–829 | 830–831 |
| EXPO | 832–957 | 958–959 |

All four checksums are always calculated, and always last. The checksum of a block of zeros is 0, so
an unused block is correct.

## 5. Reading a card

A card has a profile in a format if the format's letters are there (`0C 4A 30` at 640 for XMP, `EXPO`
at 832) and the profile's two `tck_ps` bytes aren't both 0.

A tool *must* refuse to read

- a card that section 4 refuses
- a card with a wrong checksum in any of the four blocks, also in a block that isn't used
- a card without a profile
- a card with a voltage that the keys can't describe, for example 1.55 V
- a card that only an `[[unknown]]` forbidden by section 3.5 could describe, for example one with XMP profile 3.
  So a card with the letters of a format but no profile in that format can't be read
- a card with EXPO whose bytes would also be another XMP profile (the last rule of section 3.5)

There are many ways to write the same settings down, so this document doesn't demand one exact text.
It demands one result: **writing the file back to the same card must give the same 320 bytes.**

`speed`, `cl`, `trcd`, `trp` and `tras` aren't on the card, only the exact timings are. A reader
*should* take the multiple of 100 that gives the stored `tck_ps` as `speed`, and the nearest allowed
numbers of ticks. It adds an exact value where these don't give the stored one.

A tool *should* leave out every value that the rules already give, and it *should* use `[[unknown]]`
only for bytes that no key describes. The fewer unknown bytes, the better the reader. `fine` is true
for a format if that leaves fewer unknown bytes. If one format has a profile that the other doesn't
have, `skip` says so.

**Bytes 960–1023.** They stand behind the profile area, so no file can describe them. If they hold an XMP user profile
(not all 0, and the checksum of 960–1021 is right in 1022 and 1023), a reader *must* tell the person that the card
has a profile that the file doesn't show. It still writes the file.

## 6. What a tool must refuse

- another version than `"0.1"`, or a file in which a key or a table stands before `ofp`
- a key, a table or a form that this document doesn't describe
- the same key twice in one table, or a table twice that may appear once
- `[profile.xmp]` or `[profile.expo]` before the first `[[profile]]`
- no `[[profile]]`, more than two, or a format in which all of them are skipped
- a required key that is missing where it is written (section 3.3)
- a value of the wrong kind, such as `1` for `true`, or outside its range
- a timing that a rule works out to more than 65535, where it is written (section 3.3)
- an `[[unknown]]` without `at` or `bytes`, outside 640–959, or with a byte or a value that section 3.5 forbids
- a file whose finished card would hold EXPO bytes that are also another XMP profile (section 3.5)
- an `[evidence]` without `kind`
- an output file that is the same file as an input (section 9)

## 7. Safety

- OFP describes settings. It doesn't promise that they are stable on a given module or computer.
- A tool that writes to a real module *must* save the old card first, *must* read the card back after
  writing, and *must not* touch bytes 0–639.
- The voltage limits here (1.50 V for `vdd_mv`, `vddq_mv` and `vmc_mv`, 2.10 V for `vpp_mv`) are a precaution of this
  document, not a promise. Memory that is made for less can be damaged by less.

## 8. What is not covered yet

- XMP profile 3 and the two user profiles. This version can't describe a card with XMP profile 3, or with the first
  user profile, so a tool refuses to read it, although such a card can be healthy. Writing deletes both, because
  EXPO takes their place (832–959), and a tool sets these bytes to 0 also when it writes no EXPO. The second user
  profile is in 960–1023, where a tool changes nothing.
- The fields that EXPO 1.2 added in 2026. We have no card with EXPO 1.2.
- Registered modules (RDIMM), and modules with their own clock chip (CUDIMM).
- The meaning of XMP header positions 7–9 and of `boost`, and of bits 1 and 5 in position 5 of EXPO.
  A tool writes them as section 4 says, because the cards that we read have them like that.

## 9. Conforming

A tool conforms to OFP 0.1 if it follows every *must* in this document. The suite in [`suite/`](suite/) finds many
mistakes, but not all of them. It needs two commands, and a card is a raw file of 1,024 bytes.

```
your-tool write FILE CARD_IN CARD_OUT
your-tool read  CARD_IN FILE_OUT
```

The exit code is 0 when the tool is done. When it refuses, the exit code is 2 and it leaves no output file. If there
was an older file with that name, it stays as it was.

If the output is the same file as an input, a tool *must* refuse, so that nobody loses the only copy of a card.

## 10. Where this knowledge comes from

Positions were taken from open-source programs, mainly
[DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor), and checked by us on 11 dumps of retail
modules. Eight of them, from six products, have a fast profile. The rules in section 3.2 are our own findings from those
dumps. No confidential document was used. If you hold a confidential specification, please don't send us anything from it.

XMP is a trademark of Intel Corporation. EXPO and AMD are trademarks of Advanced Micro Devices, Inc.
This project isn't connected to, or approved by, Intel, AMD or JEDEC.

## Licence

This document: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
