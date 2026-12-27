# Open Fast Profile (OFP)

**One small open text file for the fast settings of a DDR5 memory stick. A tool turns it into Intel
XMP 3.0 and AMD EXPO, and back.**

```toml
ofp = "0.1"

[[profile]]
name = "TG-6000-38-38-78"
speed = 6000
cl = 38
trcd = 38
trp = 38
tras = 78
vdd_mv = 1250
```

These are numbers from the box. For this kit (it has a second profile, see
[`examples/`](examples/)), they are enough: the tool writes all 320 bytes of the XMP and EXPO area
exactly as the factory did.

## Why

A memory stick stores its fast settings in two formats. Intel owns one and AMD owns the other, and we
found no public description of the bytes of either. Open-source projects have to work them out from
dumps, each one again.

Earlier formats asked motherboards to learn something new, and they faded. OFP doesn't ask. It
compiles into the bytes that motherboards already read.

## What is here

| | |
| --- | --- |
| [`SPEC.md`](SPEC.md) | The format, and every byte that it becomes. Version 0.1, a draft |
| [`suite/`](suite/) | 153 test cases that any tool can run |
| [`ofp.py`](ofp.py) | A readable implementation. Python 3.9 or newer, no packages needed. Its first version was written from the specification text alone |
| [`rust/`](rust/) | The Rust crate `open-fast-profile`: no heap, no unsafe code, no dependencies, small enough for a microcontroller |
| [`tools/difftest.py`](tools/difftest.py) | Compares tools on random files and cards |
| [`examples/`](examples/) | Files to start from |

The first user is [Keyway](https://github.com/Pactolus-Microelectronics/keyway), a repair tool for
these cards on an STM32 board.

## Try it

```sh
python ofp.py read  my-card.bin my-card.ofp.toml
python ofp.py write my-card.ofp.toml my-card.bin new-card.bin
```

A card is a raw dump of 1,024 bytes. These tools only change files. **They never write to a memory
stick**, and you shouldn't write a result to one unless you can restore the old card with a
programmer.

## Test your own tool

```sh
python suite/run.py -- your-tool
```

Your tool needs two commands, `write FILE CARD_IN CARD_OUT` and `read CARD_IN FILE_OUT`. It ends with
0 when it is done, and with another code when it refuses.

If it passes, let it compete with ours on random files and cards:

```sh
python tools/difftest.py -- python ofp.py -- your-tool
```

## What we tested, and what we didn't

- We read 11 dumps of retail sticks. Eight of them have a fast profile: TEAMGROUP 6000 (three) and
  8000, GeIL 8000, Corsair 5600, Crucial 5600 and G.Skill 6000. All eight became an OFP file and came
  back **byte for byte**.
- That alone proves little, because a file can carry unexplained bytes in `[[unknown]]`. The honest
  number is how many it needed: **0 to 3 of 320 bytes** per card.
- The numbers from the box alone give all 320 bytes on both TEAMGROUP products. On the other four
  products they give 223 to 293 of 320, because those makers chose some finer values themselves.
- In XMP, the meaning of three header bytes (647 to 649) isn't confirmed.
- Two implementations, in Rust and in Python, pass all test cases and gave the same answer on 10,000
  random files and 4,000 random cards, right and damaged ones. Both were made with AI help (Claude). A third one, by a person who
  has never seen the first two, would be a better proof.
- **Not tested:** EXPO 1.2, RDIMM, CUDIMM, and a computer that starts with a card made this way.

## What is new here, and what isn't

Converting XMP to EXPO isn't new: [DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor) and others do
it, and we learned the byte positions from such projects. To our knowledge, nobody has published a
vendor-neutral file format for these profiles, together with a written specification and a test suite.
If you know one, please open an issue. We will link to it here.

## Help

The most useful gift is **a dump of a stick that you own**, above all one with EXPO 1.2. Please
clear the serial number (bytes 517 to 520) first, and say that we may publish it.

Please don't send anything that you know from a confidential specification.

## Licences

| Part | Licence |
| --- | --- |
| `SPEC.md` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| All code: `ofp.py`, `rust/`, `c/`, `tools/`, `suite/run.py` | Apache 2.0, see [`LICENSE`](LICENSE) |
| Test cases and examples, except the next line | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Bytes of a real card in the suite, above all case 02 | MIT, copyright Ubihazard, see [`LICENSES/MIT-ubihazard.txt`](LICENSES/MIT-ubihazard.txt) |

Everybody may implement OFP, also in closed products. Please say "conforms to OFP 0.1" only if your
tool passes the whole suite. The bytes behind write case 02 were first published by
[ddr5-spd-recovery](https://github.com/ubihazard/ddr5-spd-recovery) (MIT, copyright Ubihazard).

XMP is a trademark of Intel Corporation. EXPO and AMD are trademarks of Advanced Micro Devices, Inc.
This project isn't connected to, or approved by, Intel, AMD or JEDEC.
