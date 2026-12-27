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
| `test_ofp.py` | tests what the suite can't see: exit codes, file names, saving, messages |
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

The program ends with 0 when it is done, with 2 when it refuses a file or a card, and with 1 when it
is used wrongly or can't read or write a file. A refusal names the line and the key.

An old output file stays as it was until the new one is complete: the program writes `CARD_OUT.new`
next to it, and renames that at the end. It never writes to one of its own input files.

## In firmware

Copy `ofp.h` and `ofp.c`. They use no heap, no input or output, no global state and no recursion, and
only three headers that every C compiler has. The library needs about 9 KB of code and 3 KB of
stack.

A compiler may add calls of its own, even with `-ffreestanding`: `memcpy`, `memmove`, `memset` and
`memcmp`, and a division function for a processor that can't divide. Your firmware must have them.
`make firmware` lists what your compiler really needs. For a Cortex-M4 it is nothing.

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
