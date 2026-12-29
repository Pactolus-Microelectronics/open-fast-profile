#![no_std]
#![forbid(unsafe_code)]
#![warn(missing_docs)]
//! Open Fast Profile (OFP) 0.1: one open text file for the fast settings of a
//! DDR5 memory module.
//!
//! [`write()`] turns the file into Intel XMP 3.0 and AMD EXPO bytes, [`read()`]
//! turns a card back into a file, and [`check()`] recalculates the four checksums.
//! The rules are in the `SPEC.md` of the repository.
//!
//! The crate only changes a byte buffer. It never talks to a memory module.
//!
//! The library needs no standard library and no heap. For a microcontroller, build
//! it with `--lib`, because the small program `ofp` in this package does need them.
//!
//! # Example
//!
//! ```
//! // A made-up card: DDR5, with a right base checksum. A real one is a dump of 1,024 bytes.
//! let mut card = [1; 1024];
//! card[2] = 0x12;
//! ofp::seal(&mut card[..512]);
//!
//! let file = r#"
//! ofp = "0.1"
//!
//! [[profile]]
//! name = "MY-6000-CL38"
//! speed = 6000
//! cl = 38
//! trcd = 38
//! trp = 38
//! tras = 78
//! vdd_mv = 1250
//! "#;
//! let origins = ofp::write(file, &mut card)?;
//! assert_eq!(card[640..643], [0x0C, 0x4A, 0x30]); // XMP 3.0 ...
//! assert_eq!(card[705], 0x25); // ... with 1.25 V
//! assert_eq!(card[832..836], *b"EXPO"); // and EXPO ...
//! assert_eq!(card[842], 0x25); // ... with 1.25 V too
//! assert_eq!(origins[705 - ofp::AREA], ofp::Origin::File); // because the file says so
//!
//! // And back. No byte of this card needs an `[[unknown]]`.
//! let mut text = String::new();
//! assert_eq!(ofp::read(&card, &mut text), Ok(0));
//! assert!(text.contains("speed = 6000"));
//!
//! // A file with a mistake is refused, and the card stays as it is.
//! let error = ofp::write("ofp = \"0.1\"\nsped = 6000", &mut card).unwrap_err();
//! assert_eq!(error.to_string(), "line 2: OFP doesn't know this key or table here");
//! # Ok::<(), ofp::Error>(())
//! ```

// To read the code, follow a file on its way to a card and back:
// keys, parse, write, read, print. `blocks` and `error` are small helpers.
mod blocks;
mod error;
mod keys;
pub mod native;
mod parse;
mod print;
mod read;
mod write;

pub use blocks::{AREA, AREA_LEN, BLOCKS, EXPO, Seal, UNCONFIRMED_HEADER_7_9, check, crc16, get16, has_user_profile_behind, seal, seals, volts};
pub use error::{Error, ErrorKind, Origin};
pub use read::read;
pub use write::write;

/// Compiles the example of the README with the tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct Readme;
