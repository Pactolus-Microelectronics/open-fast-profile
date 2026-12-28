# How to help

You don't need to write code. The most useful gift is a dump of a memory stick.

## Give us a dump

A dump is the raw 1,024 bytes of the small memory chip (SPD) on a DDR5 stick. We need sticks with XMP
3.0 or EXPO, above all with **EXPO 1.2**.

1. **Take only a stick that you own**, and read it yourself. Reading is at your own risk, and this
   project has no tool for it. Never write to the stick for us.
2. **Clear the bytes that can lead to you.** This makes a clean copy:

   ```sh
   python -c "d = open('dump.bin', 'rb').read(); z = bytes; open('clean.bin', 'wb').write(d[:514] + z(7) + d[521:555] + z(85) + d[640:960] + z(64))"
   ```

3. **Check that it still reads.** The checksum of the card covers only bytes 0 to 509, so it stays right:

   ```sh
   python ofp.py read clean.bin clean.ofp.toml
   ```

   **If the tool refuses, send the dump anyway, and copy the message.** The message can mislead: a healthy card
   with XMP profile 3 is called damaged, and one with EXPO 1.2 may be too. These are the dumps that we learn from.

4. Put `clean.bin` into a zip file, because GitHub doesn't take `.bin` files, and open an issue with
   the form **A dump of a stick**. It asks you to say that we may publish the
   bytes under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/): then everybody may use them for
   anything, and you can't take that back.

On Linux and macOS, write `python3` in place of `python`.

### What these bytes say about you

| Bytes | What they hold | Our advice |
| --- | --- | --- |
| 512–513 | maker of the stick | keep |
| 514 | where it was made | clear |
| 515–516 | year and week when it was made | clear |
| **517–520** | **serial number** | **always clear** |
| 521–550 | part number. It names the product, not you | keep |
| 551–554 | revision, maker and stepping of the memory chips | keep |
| 555–639 | free for the maker, who alone knows what stands there | clear |
| 640–959 | the XMP and EXPO profiles, which we need. If you saved a profile yourself, look at its name | keep |
| 960–1023 | a profile of your own, or more data of the maker | clear |

Clearing the serial number alone isn't enough. We compared
[two public dumps](https://github.com/ubihazard/ddr5-spd-recovery) of the same product. Their serial
numbers are 9 apart, and one more byte differs, **byte 996**: bytes 992 to 996 look like a second number
in decimal digits, and it is 9 apart too. With such a number, or with place, date and serial number, a
maker or a shop may find out which stick it was, and who bought it. A dump without them holds everything
that OFP describes today.

We have never seen EXPO 1.2 and don't know whether it uses bytes 960 to 1023. So please tell us whether
anything but zeros stood there. This prints `True` or `False`:

```sh
python -c "print(any(open('dump.bin', 'rb').read()[960:]))"
```

The positions come from the source of [DDR5SPDEditor](https://github.com/edlf/DDR5SPDEditor) and, for
maker, date and part number, also from [Memtest86+](https://github.com/memtest86plus/memtest86plus).
We can't promise that no other maker hides a number somewhere else. If you aren't sure, don't send it.

## Report a mistake

- In the specification: use the form **A problem in the specification**. Quote the sentence.
- In a tool: use the form **A bug**. The best report is a file and a card that go wrong.

## Change the specification

A file that is right today must mean the same tomorrow. So a change goes this way:

1. **A proposal.** An issue that says what can't be written down today, and which public dump or public
   document shows it.
2. **New cases in [`suite/`](suite/).** They fail before the change and pass after it.
3. **Two implementations that agree.** They pass all cases and find no difference in
   [`tools/difftest.py`](tools/difftest.py).
4. **A new version number**, in the specification and in the `ofp` key. A better sentence that changes no
   result needs no new version.

The editor, Mert Efe Şensoy, decides in the end, and says why in the issue.

## Change the code

Run this before you open a pull request. You need Python 3.9 and Rust 1.85, or newer:

```sh
cargo test --manifest-path rust/Cargo.toml
cargo build --release --manifest-path rust/Cargo.toml
python suite/run.py -- python ofp.py
python suite/run.py -- rust/target/release/ofp
python tools/difftest.py -- python ofp.py -- rust/target/release/ofp
```

Both runs of the suite must end with `351 of 351 cases passed`, or more if you added some. The last line
compares both tools on random files and cards. For other files and cards, write `--seed 7` before the
first `--`.

- For the C version, see [`c/README.md`](c/README.md).
- Found a bug? Add the case to `suite/` first, then fix it.
- Never remove or weaken a case to make a tool pass.
- Keep it small and plain. No new dependency.
- Your change gets the licence of the file that it changes. The [README](README.md#licences) lists them.

## No confidential documents

Please don't send anything that you know from a confidential specification, also not a hint such as
"byte 7 means something else". We will delete it, even if it is right. Name a public source, or show it on
a dump.
