# OFP in C99

This folder holds a C library for Open Fast Profile 0.1 and a small program that uses it. It was
written from [`SPEC.md`](../SPEC.md) and [`suite/`](../suite/) alone, to find out whether the
specification is enough.

This is version 0.1, a draft. Nobody has started a computer with a card made this way. Don't write one to a
memory stick: a wrong voltage can damage it, and a wrong card can stop the computer from starting.

| File | What it is |
| --- | --- |
| `ofp.h`, `ofp.c` | the library: `ofp_write()` and `ofp_read()` |
| `main.c` | the program of section 9: `ofp write FILE CARD_IN CARD_OUT` and `ofp read CARD_IN FILE_OUT` |
| `test_ofp.py` | tests what the suite can't see: exit codes, file names, saving, messages, and one by one each byte that section 3.5 protects |
| `fuzz.c` | random edits of the suite's files and cards |
| `Makefile` | says at its top what it can do |

```
make check        # needs GCC or Clang, and Python for the suite
make fuzz
make clean check CC=clang SANITIZE=1     # stops at a wrong memory access or undefined behaviour
make clean fuzz CC=clang SANITIZE=1
```

On Windows the program is called `mingw32-make`. It needs no Unix tools there. GCC for Windows has no
address sanitizer; with it, `SANITIZE=trap` finds undefined behaviour only.

The suite takes every exit code from 1 to 255 for a refusal, so it can't see a crash that ends with such a
code. A sanitizer ends that way. That is why `check` runs `test_ofp.py` first, which asks for exactly 2. The fuzz test also begins with all files
and cards of the suite, unchanged.

The suite also can't see why a card is refused. If the reader forgot a rule of section 3.5, its check of
its own text would still refuse the card. `test_ofp.py` and the fuzz test notice that.

The program ends with 0 when it is done, with 2 when it refuses a file or a card, and with 1 when it
is used wrongly or can't read or write a file.

A refusal always gives the reason. If a line of the file is to blame, it also names the line, and the key if
there is one. Sometimes no line is to blame: the card is refused, the file has only comments or no `[[profile]]`,
a format is left without a profile, or the finished EXPO bytes would also be another XMP profile.

An old output file stays as it was until the new one is complete: the program writes `CARD_OUT.new`
next to it, and renames that at the end. It never writes to one of its own input files.

## In firmware

Copy `ofp.h` and `ofp.c`. They use no heap, no input or output, no global state and no recursion, and
only three headers that every C compiler has. The library needs about 10 KB of code and 3 KB of
stack.

A compiler may add calls to helper functions, even with `-ffreestanding`, and your firmware must have them.
Which ones depends on the compiler, its options and the chip, so no list here can be complete. Typical are
`memcpy` and `memset`, and a division for a chip that can't divide. `make firmware` lists what your build
really needs. With GCC 14 for Arm and `-Os`, a Cortex-M4 needs nothing. A Cortex-M0 needs `__aeabi_uidiv`,
`__aeabi_uidivmod` and `__gnu_thumb1_case_uqi`, a helper for `switch`; all three are in `libgcc`, which
comes with the compiler.

The file and the card must not overlap in memory. In C++, write
`extern "C" {` and `}` around `#include "ofp.h"`.

`ofp_write()` changes the card in memory only. Section 7 of the specification says what a tool must
do before and after it writes to a real module.

## How it works, and why

- **Nothing changes before everything is right.** `ofp_write()` builds the 320 bytes on the side and
  copies them to the card in its last step. A refusal can't leave a half-written card.
- **Tables, not branches.** One table holds every key with its range. Two more say where each value
  is stored in XMP and in EXPO, and the writer and the reader share them, so the two can't disagree.
- **No list of `[[unknown]]` tables.** The library keeps only their bytes, one possible byte for each of the 320.
  So a file can have any number of these tables, and the library still needs no heap.
- **One function decides which bytes an `[[unknown]]` must leave alone.** The writer and the reader both
  ask `is_forbidden()`. The writer asks at the end of each `[[unknown]]`, because a later one could hide a
  wrong value. Only the voltages of the XMP user profile wait for the end of the file: before that, nobody knows if
  EXPO has a second profile. The parser remembers the lines, so that the message names the first wrong one.
- **Only the finished card is compared with other XMP profiles.** `holds_another_profile()` looks at the 320
  bytes and at nothing else, so it is the same for writing and reading. It isn't a part of `build()`,
  because the reader builds drafts that still lack their `[[unknown]]`. Such a draft may break the rule by
  chance while the card doesn't.
- **The reader uses the writer.** It notes a value for every key, then drops each key that the
  writer's rules give anyway: it builds the bytes without the key and looks if more of them are
  wrong. What is still wrong at the end goes into `[[unknown]]`. So it can't overlook a byte. The
  price is speed: it builds the 320 bytes 30 to 120 times for one card. On a PC that is about 1 ms.
- **The reader checks itself.** It reads its own text back and compares all 320 bytes before it says
  "done". This doubles the work, but a wrong file is worse than a slow one.
- **32 bits are enough.** The largest number that the rules can make is 255 × 2,000,000 =
  510,000,000. A sum or a product is compared with 65,535 before it is stored in 16 bits.

Where the specification left a choice, this code takes the stricter reading. For example, it refuses
a control character in a comment, because TOML does.
