#![no_std]
#![forbid(unsafe_code)]
#![warn(missing_docs)]
//! Open Fast Profile (OFP) 0.1: one open text file for the fast settings of a
//! DDR5 memory module.
//!
//! [`write()`] turns the file into Intel XMP 3.0 and AMD EXPO bytes, [`read`]
//! turns a card back into a file, and [`check`] recalculates the four checksums.
//! The rules are in the `SPEC.md` of the repository.
//!
//! The crate only changes a byte buffer. It never talks to a memory module.

mod blocks;
mod format;
pub use blocks::*;
pub use format::*;
