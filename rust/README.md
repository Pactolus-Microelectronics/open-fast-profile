# open-fast-profile

The Rust implementation of [Open Fast Profile](https://github.com/Pactolus-Microelectronics/open-fast-profile):
one small open text file for the fast settings of a DDR5 memory stick, written as Intel XMP 3.0 and
AMD EXPO, and read back. No standard library, no heap, no unsafe code, no dependencies, so it also
runs on a microcontroller.

```rust
let mut card: Vec<u8> = std::fs::read("card.bin")?; // a dump of 1,024 bytes
let origins = ofp::write(text, &mut card)?;         // changes bytes 640 to 959 of the buffer
let mut text = String::new();
let unexplained = ofp::read(&card, &mut text)?;     // and back
```

The crate only changes a byte buffer. It never talks to a memory module.

The package also has a small program for the test suite: `ofp write FILE CARD_IN CARD_OUT` and
`ofp read CARD_IN FILE_OUT`.
