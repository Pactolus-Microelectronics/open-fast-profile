# OFP in C99

This folder holds a C library for Open Fast Profile 0.1 and a small program that uses it. It was
written from [`SPEC.md`](../SPEC.md) and [`suite/`](../suite/) alone, to find out whether the
specification is enough.

| File | What it is |
| --- | --- |
| `ofp.h`, `ofp.c` | the library: `ofp_write()` and `ofp_read()` |
| `main.c` | the program of section 9: `ofp write FILE CARD_IN CARD_OUT` and `ofp read CARD_IN FILE_OUT` |
| `fuzz.c` | random edits of the suite's files and cards |
| `Makefile` | says at its top what it can do |

```
make check        # needs GCC or Clang, and Python for the suite
make fuzz
```

The program ends with 0 when it is done, with 2 when it refuses a file or a card, and with 1 when it
is used wrongly or can't read or write a file. It creates the output file only after everything has
worked.

## In firmware

Copy `ofp.h` and `ofp.c`. They use no heap, no input or output, no global state and no recursion, and
only three headers that every C compiler has. The library needs about 9 KB of code and 4 KB of
stack. On processors without a divide instruction, the compiler adds its own division function.

`ofp_write()` changes the card in memory only. Section 7 of the specification says what a tool must
do before and after it writes to a real module.

## How it works, and why

- **Nothing changes before everything is right.** `ofp_write()` builds the 320 bytes on the side and
  copies them to the card in its last step. A refusal can't leave a half-written card.
- **One table holds every key**, with its range and the tables that take it. A new key is one line
  there, plus its rule and its position.
- **`[[unknown]]` is a layer over the 320 bytes**, not a list. A file can have any number of them,
  and the library still needs no heap.
- **The reader uses the writer.** It turns the card into settings, builds the bytes from them, and
  puts every byte that differs into `[[unknown]]`. So it can't overlook a byte.
- **The reader checks itself.** It reads its own text back and compares all 320 bytes before it says
  "done". This doubles the work, but a wrong file is worse than a slow one.
- **32 bits are enough.** The largest number that the rules can make is 255 × 2,000,000 =
  510,000,000. A sum or a product is compared with 65,535 before it is stored in 16 bits.

Where the specification left a choice, this code takes the stricter reading. For example, it refuses
a control character in a comment, because TOML does.
