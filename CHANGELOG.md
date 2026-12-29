# Changes

The specification and the tools carry the same version number.

## 0.1.0, not released yet

The first version. It is a draft for comments.

- `SPEC.md`: the file format, and every byte that it becomes in XMP 3.0 and EXPO 1.0
- `CARD.md`, draft 1: the OFP profile on the card, with `native.py` and the module `native` of the Rust crate
- `suite/`: 351 test cases for any tool, with a program that runs them
- `ofp.py`: an implementation in Python, one file, without packages
- `rust/`: the crate `open-fast-profile`, without the standard library, a heap or unsafe code
- `c/`: a C99 library for firmware and a small program, written from `SPEC.md` and `suite/` alone
- `web/`: a page for the browser that shows a file and its bytes side by side, and sends nothing anywhere
- `tools/difftest.py`: compares tools on random files and cards
- `examples/`: four files, each with its public source

Not covered: EXPO 1.2, XMP profile 3 and the user profiles, RDIMM and CUDIMM. We haven't
started a computer with a card made this way.
