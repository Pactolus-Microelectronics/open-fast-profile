# Open Fast Profile (OFP)

**One small text file for the fast settings of a DDR5 memory stick. A tool turns it into the bytes of
Intel XMP 3.0 and AMD EXPO, and back.**

**Does it work?** For the bytes, yes: on a public dump of a TEAMGROUP stick, our example file gives
back every byte that the factory wrote, and [you can check that](#check-our-claim). In a computer,
we don't know: **we haven't started one with a card made this way.** This is version 0.1, a draft
for comments.

**[Try it in your browser.](https://pactolus-microelectronics.github.io/open-fast-profile/)** Nothing to install.

**Try it on your computer, in one minute.** You need Python 3.9 or newer and
[these files](https://github.com/Pactolus-Microelectronics/open-fast-profile/archive/refs/heads/main.zip),
but no memory stick. Unpack them, open a terminal in that folder, and run:

```sh
python -c "open('card.bin', 'wb').write(bytes.fromhex(open('suite/card-a.hex').read()))"
python ofp.py write examples/ddr5-6000-cl38.ofp.toml card.bin fast.bin
python ofp.py read fast.bin fast.ofp.toml
python suite/run.py -- python ofp.py
```

On Linux and macOS, write `python3` in place of every `python`, also after `--`.

![The playground: a text file on the left, and the bytes that it becomes in Intel XMP 3.0 and AMD EXPO on the right. The line "cl = 38" is lit, together with its bytes in both formats.](docs/playground.png)

## What these commands do

1. The first one makes a card: a raw file of 1,024 bytes, as a dump of a real stick would be. This one is
   made up and comes from the test suite.
2. `write` puts both formats on it. It says nothing when all is well.
3. `read` turns the new card back into text. Open `fast.ofp.toml`: it holds the numbers of the example.
4. The last one tests the Python tool and ends with `152 of 152 cases passed`. It takes about half a
   minute, and longer on a busy computer.

They are the same in Bash, PowerShell and the Windows command prompt. They only change files.
**They never write to a memory stick**, and you shouldn't write a result to one unless you can restore the
old card with a programmer.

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

This is a complete file. What it doesn't say comes from the card or from a rule in
[`SPEC.md`](SPEC.md). More files are in [`examples/`](examples/): numbers that makers print, not a
promise that they run on your computer.

## Why

A memory stick stores its fast settings in two formats. Intel owns XMP and AMD owns EXPO. [AMD calls
EXPO open and
royalty-free](https://www.tweaktown.com/news/88198/amd-announces-expo-technology-overclock-your-ddr5-ram-with-zen-4-cpu/index.html),
but we found no official public description of the bytes of either one. Open-source projects have to
work them out from dumps, each one again.

OFP is not a third format for motherboards to learn. It becomes the bytes that they already read.

## What is here

| | |
| --- | --- |
| [`SPEC.md`](SPEC.md) | The format, and every byte that it becomes |
| [`suite/`](suite/) | 152 test cases that any tool can run |
| [`ofp.py`](ofp.py) | A readable implementation. Python 3.9 or newer, no packages needed |
| [`rust/`](rust/) | The Rust crate `open-fast-profile`: no heap, no unsafe code, no dependencies. It builds for a Cortex-M4 |
| [`tools/difftest.py`](tools/difftest.py) | Compares tools on random files and cards |
| [`examples/`](examples/) | Files to start from |

The first user is [Keyway](https://github.com/Pactolus-Microelectronics/keyway), a repair tool for
these cards on an STM32 board.

## Use your own card or tool

A card is a raw dump of 1,024 bytes.

```sh
python ofp.py read my-card.bin my-card.ofp.toml
python ofp.py write my-card.ofp.toml my-card.bin new-card.bin
```

Your own tool needs the same two commands. It ends with 0 when it is done. When it refuses, it ends
with 2 and leaves no file.

```sh
python suite/run.py -- your-tool
python tools/difftest.py -- python ofp.py -- your-tool
```

The second line lets it compete with ours on random files and cards. That takes some minutes.

## What we tested, and what we didn't

**You can repeat this:**

- Both tools, in Rust and in Python, pass all cases of the suite.
- At commit `e98af02` they gave the same answer on 10,000 random files and 4,000 random cards: seeds 101
  to 104, each with `--files 2500 --cards 1000`. Most of these are damaged on purpose and must be refused.
  [CONTRIBUTING](CONTRIBUTING.md#change-the-code) shows how to run the comparison.
  One difference is known, and this run can't show it: with a control character in a comment, the
  Python tool refuses the file and the Rust tool accepts it.
- One real product, the TEAMGROUP kit [below](#check-our-claim): every byte, without any `[[unknown]]`.

**You can't repeat this.** We have dumps of six products with a fast profile. One is the public one below.
The other five are private, and we have no permission to publish them:

- The five became an OFP file and came back byte for byte: TEAMGROUP 8000, GeIL 8000, Corsair 5600,
  Crucial 5600 and G.Skill 6000. That alone proves little, because a file can carry unexplained bytes
  in `[[unknown]]`. The honest number is how many it needed: **0 to 3 of 320 bytes** per card.
- The few numbers of a profile, as in the file above, give all 320 bytes on the TEAMGROUP 8000 too.
  On the other four products they give 223 to 293 of 320, because those makers chose some finer
  values themselves.

**Not tested, or not known:**

- A computer that starts with a card made this way.
- EXPO 1.2, RDIMM and CUDIMM.
- What three header bytes of XMP (647 to 649) mean. The tools write `01 03 12`, and the playground marks
  them as unexplained.

### Check our claim

The project [ddr5-spd-recovery](https://github.com/ubihazard/ddr5-spd-recovery) published two dumps
of a TEAMGROUP T-Create Expert DDR5-6000 kit. We use one of them. Get them into this folder:

```
git clone https://github.com/ubihazard/ddr5-spd-recovery
```

Then let the example file write the fast settings again, and compare all 1,024 bytes. `write` first
sets the old settings to zero, so nothing of them can slip through. The last line prints `True`.

```
python -c "import glob, shutil; shutil.copy(glob.glob('ddr5-spd-recovery/dumps/*/*/*eef6.spd')[0], 'factory.bin')"
python ofp.py write examples/ddr5-6000-cl38.ofp.toml factory.bin rebuilt.bin
python -c "print(open('factory.bin', 'rb').read() == open('rebuilt.bin', 'rb').read())"
```

The maker prints the numbers of the first profile. The second one isn't on its data sheet, so we
took those numbers from the dump.

## How it was made

The specification, the test suite, both tools and these texts were made with AI help (Claude). Things from
the same source can share a mistake. A third tool, by a person who has never seen the first two, would be a
better proof.

The byte positions come from open-source projects, above all
[DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor), and from the dumps. We used no confidential
document.

## What is new here, and what isn't

Turning XMP into EXPO isn't new: [DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor) does it. On
27 December 2026 we searched GitHub and the web for a text format for these profiles that belongs to
no memory or processor maker and comes with a specification and a test suite. We found none. If you
know one, please open an issue. We will link to it here.

## Help

The most useful gift is **a dump of a stick that you own**, above all one with EXPO 1.2.
[`CONTRIBUTING.md`](CONTRIBUTING.md) shows which bytes to clear first. Please don't send anything
that you know from a confidential specification.

## Licences

| Part | Licence |
| --- | --- |
| `SPEC.md` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| All code: `ofp.py`, `rust/`, `tools/`, `suite/run.py` | Apache 2.0, see [`LICENSE`](LICENSE) |
| Test cases and examples | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |

Everybody may implement OFP, also in closed products. Please say "conforms to OFP 0.1" only if your
tool passes the whole suite. The bytes behind write case 02 were first published by
[ddr5-spd-recovery](https://github.com/ubihazard/ddr5-spd-recovery) (MIT, copyright Ubihazard).

XMP is a trademark of Intel Corporation. EXPO and AMD are trademarks of Advanced Micro Devices, Inc.
This project isn't connected to, or approved by, Intel, AMD or JEDEC.
