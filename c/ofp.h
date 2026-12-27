/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Open Fast Profile (OFP) 0.1 in C99. SPEC.md says what everything means.
 *
 * Two functions: ofp_write() puts a file on a card, ofp_read() turns a card back into a file.
 * They work in memory only: no heap, no files, no global state, no recursion. That is what
 * firmware needs. They need about 3 KB of stack.
 */
#ifndef OFP_H
#define OFP_H

#include <stddef.h>
#include <stdint.h>

#define OFP_CARD_SIZE 1024u /* a card, section 2 */
#define OFP_FILE_MAX 16384u /* no file that ofp_read() makes is longer */

/* OFP_DONE is 0. Everything else means "refused", and says why. */
enum ofp_result {
    OFP_DONE,
    /* about the card */
    OFP_CARD_SIZE_WRONG,
    OFP_CARD_NOT_DDR5,
    OFP_CARD_BASE_CHECKSUM,
    OFP_CARD_PROFILE_CHECKSUM,
    OFP_CARD_NO_PROFILE,
    OFP_CARD_VOLTAGE,
    /* about the file */
    OFP_FILE_VERSION,
    OFP_FILE_FORM,
    OFP_FILE_COMMENT,
    OFP_FILE_TABLE,
    OFP_FILE_TABLE_TWICE,
    OFP_FILE_TABLE_ALONE,
    OFP_FILE_PROFILES,
    OFP_FILE_KEY,
    OFP_FILE_KEY_TWICE,
    OFP_FILE_KEY_MISSING,
    OFP_FILE_VALUE,
    OFP_FILE_RANGE,
    OFP_FILE_TIMING,
    OFP_FILE_SKIPPED,
    OFP_FILE_UNKNOWN,
    /* about the caller, or about this library */
    OFP_NO_ROOM,
    OFP_NOT_CONFIRMED
};

/*
 * Section 4. Reads the file and changes bytes 640-959 of the card, nothing else.
 * If the result isn't OFP_DONE, the card is unchanged.
 * `line` may be NULL. It gets the line where reading the file stopped, or 0 for a problem that
 * belongs to no line.
 */
enum ofp_result ofp_write(const uint8_t *file, size_t file_size, uint8_t *card, size_t card_size,
                          size_t *line);

/*
 * Section 5. Turns the card into a file. The card isn't changed.
 * `file` has room for `file_max` bytes; OFP_FILE_MAX is always enough. There is no zero byte at the
 * end. `file_size` gets the length, and 0 if the result isn't OFP_DONE.
 */
enum ofp_result ofp_read(const uint8_t *card, size_t card_size, uint8_t *file, size_t file_max,
                         size_t *file_size);

/* One plain English sentence for a result. Never NULL. */
const char *ofp_explain(enum ofp_result result);

#endif
