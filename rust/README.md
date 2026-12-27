# open-fast-profile

The Rust implementation of [Open Fast Profile](https://github.com/Pactolus-Microelectronics/open-fast-profile):
one small open text file for the fast settings of a DDR5 memory stick, written as Intel XMP 3.0 and
AMD EXPO, and read back. No standard library, no heap, no unsafe code, no dependencies, so it also
runs on a microcontroller.

```rust,no_run
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let file = std::fs::read_to_string("my-profile.ofp.toml")?;
    let mut card = std::fs::read("card.bin")?; // a dump of 1,024 bytes
    ofp::write(&file, &mut card)?; // changes bytes 640 to 959 of the buffer
    std::fs::write("new-card.bin", &card)?;

    let mut text = String::new(); // and back
    let unexplained = ofp::read(&card, &mut text)?;
    println!("{text}\n{unexplained} bytes that nobody has explained in public");
    Ok(())
}
```

The crate only changes a byte buffer. It never talks to a memory module.

The package also has a small program for the test suite: `ofp write FILE CARD_IN CARD_OUT` and
`ofp read CARD_IN FILE_OUT`.

In the repository, `cargo test` runs every case of the test suite. If it passes, the crate conforms to
OFP 0.1. It needs Rust 1.85 or newer.
