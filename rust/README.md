# open-fast-profile

The Rust implementation of [Open Fast Profile](https://github.com/Pactolus-Microelectronics/open-fast-profile):
one small open text file for the fast settings of a DDR5 memory stick, written as Intel XMP 3.0 and
AMD EXPO, and read back. No standard library, no heap, no unsafe code, no dependencies, so it can
also be built for a microcontroller. Rust 1.85 or newer is enough.

This is version 0.1, a draft. Nobody has started a computer with a card made this way. Don't write one to a
memory stick: a wrong voltage can damage it, and a wrong card can stop the computer from starting.

```rust,no_run
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let file = std::fs::read_to_string("my-profile.ofp.toml")?;
    let mut card = std::fs::read("card.bin")?; // a dump of 1,024 bytes
    ofp::write(&file, &mut card)?; // changes bytes 640 to 959 of the buffer
    std::fs::write("new-card.bin", &card)?;

    let mut text = String::new(); // and back
    let unexplained = ofp::read(&card, &mut text)?;
    println!("{text}\n{unexplained} bytes have no key, so they are in [[unknown]]");
    Ok(())
}
```

The crate only changes a byte buffer. It never talks to a memory module.

The package also has a small program for the test suite: `ofp write FILE CARD_IN CARD_OUT` and
`ofp read CARD_IN FILE_OUT`.

A known limit: if a byte in the names of a card is damaged, `ofp read` can put more bytes into
`[[unknown]]` than necessary. The card still comes back byte for byte.

## Test it

```sh
git clone https://github.com/Pactolus-Microelectronics/open-fast-profile
cd open-fast-profile/rust
cargo test
```

This runs every case of the test suite, and it names each one that fails. If all tests pass, the crate
and its program conform to OFP 0.1. The published package will not contain the suite.
