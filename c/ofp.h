/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Open Fast Profile (OFP) 0.1 in C99. SPEC.md says what everything means.
 *
 * Two functions: ofp_write() puts a file on a card, ofp_read() turns a card back into a file. After
 * ofp_read(), ask ofp_has_hidden_profile() if there is something to tell the person.
 * They work in memory only: no heap, no files, no global state, no recursion. That is what
 * firmware needs. They need about 3 KB of stack.
 *
 * The memory of the file and of the card must not overlap, in both functions.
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
    OFP_CARD_FORBIDDEN,
    OFP_CARD_ANOTHER_PROFILE,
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
    OFP_FILE_ANOTHER_PROFILE,
    /* about the caller, or about this library */
    OFP_NO_ROOM,
    OFP_NOT_CONFIRMED
};

/* Where a file is wrong. If something is missing in a table, `line` is the line of its header. */
struct ofp_place {
    size_t line;     /* 0 if the problem belongs to no line */
    const char *key; /* for example "vdd_mv", or NULL. The text is a constant of the library. */
};

/*
 * Section 4. Reads the file and changes bytes 640-959 of the card, nothing else.
 * If the result isn't OFP_DONE, the card is unchanged, and `place` says where the file is wrong.
 * `place` may be NULL.
 */
enum ofp_result ofp_write(const uint8_t *file, size_t file_size, uint8_t *card, size_t card_size,
                          struct ofp_place *place);

/*
 * Section 5. Turns the card into a file. The card isn't changed.
 * `file` has room for `file_max` bytes; OFP_FILE_MAX is always enough. There is no zero byte at the
 * end. `file_size` gets the length, and 0 if the result isn't OFP_DONE.
 */
enum ofp_result ofp_read(const uint8_t *card, size_t card_size, uint8_t *file, size_t file_max,
                         size_t *file_size);

/*
 * Section 5. 1 if bytes 960-1023 of the card hold an XMP user profile, otherwise 0. No file can show
 * it. So a program that has read a card must ask this, and must tell the person if the answer is 1.
 */
int ofp_has_hidden_profile(const uint8_t *card, size_t card_size);

/* One plain English sentence for a result. Never NULL. */
const char *ofp_explain(enum ofp_result result);

#endif
