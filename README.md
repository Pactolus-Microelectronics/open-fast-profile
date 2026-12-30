# Open Fast Profile (OFP)

[![CI](https://github.com/Pactolus-Microelectronics/open-fast-profile/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Pactolus-Microelectronics/open-fast-profile/actions/workflows/ci.yml)

Memory sticks can run faster than the basic standard, but only if the computer finds the right
settings stored on the stick. A small chip on the stick holds them. It is called SPD, and on DDR5 it has
1,024 bytes. We call these bytes the stick's **card**. Intel's format for the fast settings is XMP, and AMD's is EXPO.

**OFP is one small text file for these settings. A tool turns it into the bytes of XMP 3.0 and EXPO, and
back.** It is for people who write firmware, tools or tests for DDR5 memory.

<img src="docs/ofp-idea.jpg" width="720" alt="One small text file with a name, a speed, timings and a voltage becomes three things: the bytes of XMP for Intel, the bytes of EXPO for AMD, and 32 bytes of OFP for people">

`ofp.py` writes XMP and EXPO. The 32 bytes for people are a step of their own, with [`native.py`](native.py).

The presentation of 30 December 2026: [PDF](presentation/Keyway-presentation.pdf) and
[PowerPoint](presentation/Keyway-presentation.pptx). The PowerPoint has the films inside.

**Does it work?** For one public card, yes: our example file gives back all 320 bytes of both formats as the
factory of a TEAMGROUP stick wrote them, and [you can check that](#check-our-claim). In a computer, we
don't know: **we haven't started one with a card made this way.** This is version 0.1, a draft for comments.

**No tool here can write to a memory stick.** They only read and write files.

**Try it on your computer, in one minute.** You need Python 3.9 or newer, but no memory stick. Download
[these files](https://github.com/Pactolus-Microelectronics/open-fast-profile/archive/refs/heads/main.zip),
unpack them, open a terminal in the folder that holds `ofp.py`, and run:

```sh
python -c "open('card.bin', 'wb').write(bytes.fromhex(open('suite/card-a.hex').read()))"
python ofp.py write examples/ddr5-6000-cl38.ofp.toml card.bin fast.bin
python ofp.py read fast.bin fast.ofp.toml
python suite/run.py -- python ofp.py
```

On Linux and macOS, write `python3` in place of every `python`, also after `--`. If Windows says that Python
was not found, install it from [python.org](https://www.python.org/downloads/). If it is installed already,
write `py` in place of `python`.

## What these commands do

1. The first one makes a card from the test suite. It is made up, except for 40 bytes
   of timings that also stand on a real stick.
2. `write` puts both formats on it. It says nothing when all is well.
3. `read` turns the new card back into text. Open `fast.ofp.toml`: it holds the numbers of the example.
4. The last one tests the Python tool and ends with `351 of 351 cases passed`. It takes about half a
   minute, and longer on a busy computer.

They are the same in Bash, PowerShell and the Windows command prompt.

## The file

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

A value that isn't in the file comes from the card, or from a rule in [`SPEC.md`](SPEC.md). More files are in
[`examples/`](examples/). Their numbers are printed by the makers, and in one file some come from a dump. They are
no promise that your computer runs with them.

## Why

Two formats hold nearly the same numbers in different places. Intel owns XMP and AMD owns EXPO. [TweakTown
reports](https://www.tweaktown.com/news/88198/amd-announces-expo-technology-overclock-your-ddr5-ram-with-zen-4-cpu/index.html)
that AMD made EXPO open and royalty-free, but we found no official public description of the bytes of either one.

OFP is not a third format for motherboards to learn. A tool turns it into the two formats that exist already.

## What is here

| | |
| --- | --- |
| [`SPEC.md`](SPEC.md) | The format, and every byte that it becomes |
| [`CARD.md`](CARD.md) | New, draft 1: the OFP profile on the card, 32 bytes that say who made a profile and where its numbers come from, with a seal that notices an accidental change |
| [`suite/`](suite/) | 351 test cases that any tool can run |
| [`ofp.py`](ofp.py) | A readable implementation. Python 3.9 or newer, no packages needed |
| [`native.py`](native.py) | Reads and writes the OFP profile on the card |
| [`rust/`](rust/) | The Rust crate `open-fast-profile`: no heap, no unsafe code, no dependencies. It builds for a Cortex-M4 |
| [`c/`](c/) | A C99 library, also for firmware, and [how to build it](c/README.md) |
| [`web/`](web/) | A page that shows the file and its bytes side by side. [Open it](https://pactolus-microelectronics.github.io/open-fast-profile/), or [start it on your computer](web/README.md) |
| [`tools/difftest.py`](tools/difftest.py) | Compares tools on random files and cards |
| [`examples/`](examples/) | Files to start from |

Two programs use it: [Keyway](https://github.com/Pactolus-Microelectronics/keyway), a repair tool for these cards that runs on an
STM32 board, and the desktop app [OFP Studio](https://github.com/Pactolus-Microelectronics/ofp-studio). All three repositories
belong to Pactolus Microelectronics.

## Use your own card or tool

> **Warning.** `write` deletes XMP profile 3 and the first user profile, if the card has them. Don't write the
> new card to a memory stick. A wrong voltage can damage the stick, and a wrong card can stop your computer from
> starting.

```sh
python ofp.py read my-card.bin my-card.ofp.toml
python ofp.py write my-card.ofp.toml my-card.bin new-card.bin
```

A tool ends with 0 when it is done. When it refuses, it ends with 2 and writes nothing; an older output
file stays. It also refuses an output that is one of its input files, because that could be your only copy.

```sh
python suite/run.py -- your-tool
python tools/difftest.py -- python ofp.py -- your-tool
```

Put the path of your program in place of `your-tool`. The first line runs the test suite. The second one gives
random files and cards to your tool and to ours, and compares the answers. Each takes about a minute, or longer
if your tool starts slowly.

## What we tested, and what we didn't

**You can repeat this:**

- All three tools, in Python, Rust and C, pass all 351 cases of the suite.
- On 200 random files and 150 random cards (commit `3e1113e`, `--seed 501 --files 200 --cards 150`), the three
  tools refused the same 252 and gave the same bytes for the other 98. The text that they write for a card can
  differ.
- For one real product, the TEAMGROUP kit [below](#check-our-claim), the example file gives all 320 bytes. It needs
  no `[[unknown]]`. We made the rules with this card in front of us, so it shows that they fit. It doesn't prove that they
  are right for every stick.

**You can't repeat this.** We have dumps, which are copies of a card, of six products with a fast profile. One
is the public one below. The other five are private, and we have no permission to publish them:

- We turned each of the five into an OFP file and back, and every byte came back: TEAMGROUP 8000, GeIL 8000,
  Corsair 5600, Crucial 5600 and G.Skill 6000. **0 to 3 of 320 bytes** per card had no key and went into `[[unknown]]`.
- A short file like the one above was enough for the TEAMGROUP 8000 too. The other four need more keys, because
  makers round differently. A file can hold the exact values.

**Not known:**

- Whether a computer starts with a card made this way.
- What bytes 647 to 649 of XMP mean. The tools write `01 03 12`.
- What the key `boost` does exactly, and what bits 1 and 5 of byte 837 in EXPO mean. DDR5SPDEditor has names for
  them, but we haven't checked these names.

**Not covered:** EXPO 1.2, XMP profile 3, the user profiles, RDIMM and CUDIMM. The key `revision` changes only the
version number, and adds no field of EXPO 1.2. `read` refuses a healthy card with XMP profile 3 and says that a
checksum is wrong.

### Check our claim

The project [ddr5-spd-recovery](https://github.com/ubihazard/ddr5-spd-recovery) published two dumps
of a TEAMGROUP T-Create Expert DDR5-6000 kit. We use one of them. With git, run this in our folder:

```
git clone https://github.com/ubihazard/ddr5-spd-recovery
```

Without git, download [their zip](https://github.com/ubihazard/ddr5-spd-recovery/archive/refs/heads/main.zip)
and unpack it. Move the folder that holds `dumps` next to `ofp.py`, and name it `ddr5-spd-recovery`.

Then let the example file write the fast settings again, and compare all 1,024 bytes. `write` first
sets the old settings to zero, so nothing of them can slip through. The last line prints `True`.

```
python -c "import glob, shutil; shutil.copy(glob.glob('ddr5-spd-recovery/dumps/*/*/*eef6.spd')[0], 'factory.bin')"
python ofp.py write examples/ddr5-6000-cl38.ofp.toml factory.bin rebuilt.bin
python -c "print(open('factory.bin', 'rb').read() == open('rebuilt.bin', 'rb').read())"
```

> **Warning.** `rebuilt.bin` is only for comparing. Don't write it to a memory stick: a wrong voltage can damage
> the stick, and a wrong card can stop your computer from starting. On another card, `write` also deletes XMP profile 3 and
> the first user profile.

The maker prints the numbers of the first profile. We didn't find those of the second one in its papers, so we
took them from the dump.

## How it was made

The specification, the test suite, all tools and these texts were made with AI help (Claude). The C version
was written from `SPEC.md` and the suite alone, by an AI that saw neither of the other two tools. It is
still AI. Better proof would be a tool by a person who has seen none of the three.

We took byte positions from the open-source program [DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor)
(GPL-3.0), but no code, and checked them on the dumps. We don't know where its authors got them. We used
no confidential document.

## What is new here, and what isn't

Turning XMP into EXPO isn't new. [DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor) does it, and [DDR5 Timing
Studio](https://github.com/urwurw-code/ddr5-timing-studio) does it in both directions. That one can also save a profile
as JSON, but we found no specification of this JSON.

On 27 December 2026 we searched GitHub and the web. We looked for a text format for these profiles that has a
specification and a test suite, and belongs to no maker of memory or processors. We found none. If you know one,
please open an issue.

## Help

The most useful gift is **a dump of a stick that you own**, above all one with EXPO 1.2.
[`CONTRIBUTING.md`](CONTRIBUTING.md) shows which bytes to clear first. Please don't send anything
that you know from a confidential specification.

## Licences

| Part | Licence |
| --- | --- |
| `SPEC.md`, `CARD.md` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| All code: `ofp.py`, `native.py`, `rust/`, `c/`, `tools/`, `web/` with its typeface, `suite/run.py` | Apache 2.0, see [`LICENSE`](LICENSE) |
| Test cases and examples, except the next row | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Bytes of a real TEAMGROUP card in the suite: case 02 of `suite/write/` and `suite/read/`, and 40 bytes of card A | MIT, copyright Ubihazard. [`LICENSES/MIT-ubihazard.txt`](LICENSES/MIT-ubihazard.txt) says where they stand. First published by [ddr5-spd-recovery](https://github.com/ubihazard/ddr5-spd-recovery) |

Everybody may implement OFP, also in closed products. Please say "conforms to OFP 0.1" only if your
tool passes the whole suite and follows every *must* in [`SPEC.md`](SPEC.md).

XMP is a trademark of Intel Corporation. EXPO and AMD are trademarks of Advanced Micro Devices, Inc.
This project isn't connected to, or approved by, Intel, AMD or JEDEC.
