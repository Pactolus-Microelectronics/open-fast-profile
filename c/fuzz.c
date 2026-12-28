/* SPDX-License-Identifier: Apache-2.0 */
/*
 * A small fuzz test: random edits of the suite's files and cards.
 *
 *   fuzz COUNT SEED suite/card-a.hex suite/card-b.hex suite/.../FILES...
 *
 * It looks for crashes, best with the sanitizers of the compiler, and it checks these promises:
 *   1. a refusal leaves the card unchanged;
 *   2. a write leaves bytes 0-639 and 960-1023 unchanged, and all four checksums are right;
 *   3. every card that was written can be read, whatever [[unknown]] stands in the file;
 *   4. what ofp_read() makes gives the same 320 bytes again;
 *   5. ofp_read() refuses a card only for a reason in SPEC.md section 5;
 *   6. ofp_has_hidden_profile() notices a user profile in bytes 960-1023, and nothing else.
 * Every input sits in a block of memory of exactly its size, so the address sanitizer sees a read
 * that goes one byte too far. The same COUNT and SEED always give the same inputs.
 */
#if defined _WIN32 && !defined _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS /* Microsoft's headers call fopen() deprecated */
#endif
#include "ofp.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_INPUTS 1024
#define MAX_TEXT 200000u

struct input {
    uint8_t *bytes;
    size_t size;
};

static struct input texts[MAX_INPUTS], cards[MAX_INPUTS];
static size_t text_count, card_count;
static uint64_t state;

static uint32_t below(size_t limit) /* xorshift64*; `limit` is at least 1 */
{
    state ^= state >> 12;
    state ^= state << 25;
    state ^= state >> 27;
    return (uint32_t)((state * 2685821657736338717u >> 32) % limit);
}

static void fail(const char *what, unsigned long round)
{
    printf("FAILED in round %lu: %s\n", round, what);
    exit(1);
}

static void *room(size_t size)
{
    void *memory = malloc(size == 0 ? 1 : size);
    if (memory == NULL) {
        puts("no memory");
        exit(1);
    }
    return memory;
}

/* ---- cards ---- */

static const struct { unsigned from, size; } blocks[5] = {
    { 0, 510 }, { 640, 62 }, { 704, 62 }, { 768, 62 }, { 832, 126 }
};

/* Written in another way than in ofp.c on purpose: a mistake there isn't repeated here. */
static unsigned crc16(const uint8_t *from, size_t size)
{
    unsigned crc = 0;
    while (size-- > 0) {
        unsigned x = (crc >> 8 ^ *from++) & 0xFFu;
        x ^= x >> 4;
        crc = (crc << 8 ^ x << 12 ^ x << 5 ^ x) & 0xFFFFu;
    }
    return crc;
}

static int block_is_right(const uint8_t *card, int i)
{
    const uint8_t *from = card + blocks[i].from;
    unsigned crc = crc16(from, blocks[i].size);
    return from[blocks[i].size] == (crc & 0xFFu) && from[blocks[i].size + 1] == crc >> 8;
}

static void repair(uint8_t *card, int i)
{
    uint8_t *from = card + blocks[i].from;
    unsigned crc = crc16(from, blocks[i].size);
    from[blocks[i].size] = (uint8_t)(crc & 0xFFu);
    from[blocks[i].size + 1] = (uint8_t)(crc >> 8);
}

static int voltage_fits(uint8_t byte, unsigned low, unsigned high)
{
    for (unsigned mv = low; mv <= high; mv += 50)
        if (byte == mv / 1000 * 32 + mv % 1000 / 50)
            return 1;
    return 0;
}

static int all_zero(const uint8_t *card, unsigned from, unsigned to)
{
    while (from <= to && card[from] == 0)
        from++;
    return from > to;
}

/* Like block_is_right(), for the two XMP profiles that would share their place with EXPO. */
static int is_xmp_block(const uint8_t *from)
{
    unsigned crc = crc16(from, 62);
    return from[62] == (crc & 0xFFu) && from[63] == crc >> 8;
}

/* Sections 3.5 and 5, only from their words: must this card be readable? */
static int must_be_readable(const uint8_t *card)
{
    int xmp = memcmp(card + 640, "\x0C\x4A\x30", 3) == 0, expo = memcmp(card + 832, "EXPO", 4) == 0;
    int xmp_profiles = 0, expo_profiles = 0, second_expo = 0;

    if (card[2] != 0x12)
        return 0;
    for (int i = 0; i < 5; i++)
        if (!block_is_right(card, i))
            return 0;

    /* The profiles that are there need voltages that a key can hold. Of the others, no voltage and no
       clock may be left, because an [[unknown]] must not give one. */
    for (unsigned n = 0; n < 2; n++) {
        unsigned x = 704 + 64 * n, e = 842 + 40 * n;
        if (xmp && !all_zero(card, x + 5, x + 6)) {
            xmp_profiles++;
            if (!voltage_fits(card[x], 1500, 2100) || !voltage_fits(card[x + 1], 1000, 1500)
                || !voltage_fits(card[x + 2], 1000, 1500) || !voltage_fits(card[x + 4], 1000, 1500))
                return 0;
        } else if (!all_zero(card, x, x + 2) || !all_zero(card, x + 4, x + 6)) {
            return 0;
        }
        if (expo && !all_zero(card, e + 4, e + 5)) {
            expo_profiles++;
            second_expo = n == 1;
            if (!voltage_fits(card[e], 1000, 1500) || !voltage_fits(card[e + 1], 1000, 1500)
                || !voltage_fits(card[e + 2], 1500, 2100))
                return 0;
        } else if (!all_zero(card, e, e + 2) || !all_zero(card, e + 4, e + 5)) {
            return 0;
        }
    }
    /* The letters: complete and with a profile, or none of them at all. */
    if (xmp ? xmp_profiles == 0 : !all_zero(card, 640, 642))
        return 0;
    if (expo ? expo_profiles == 0 : !all_zero(card, 832, 959))
        return 0;
    if ((card[643] >> 2) % 2 == 1) /* XMP profile 3 */
        return 0;
    if (!second_expo && (!all_zero(card, 896, 898) || card[900] != 0))
        return 0;
    if (expo && (is_xmp_block(card + 832) || (!all_zero(card, 896, 957) && is_xmp_block(card + 896))))
        return 0;
    return xmp_profiles + expo_profiles > 0;
}

/* Reads the card and writes the result back. Returns 1 if the card could be read. */
static int check_read(const uint8_t *card, size_t size, unsigned long round, size_t *longest)
{
    uint8_t *text = room(OFP_FILE_MAX), *exact, *copy;
    size_t text_size = 1;
    enum ofp_result result = ofp_read(card, size, text, OFP_FILE_MAX, &text_size);
    int hidden = size == OFP_CARD_SIZE && !all_zero(card, 960, 1021) && is_xmp_block(card + 960);

    if (ofp_has_hidden_profile(card, size) != hidden)
        fail("the user profile in bytes 960-1023 isn't noticed, or there is none", round);
    if (result != OFP_DONE) {
        free(text);
        if (text_size != 0)
            fail("a size after a refusal", round);
        if (result == OFP_NO_ROOM || result == OFP_NOT_CONFIRMED || result >= OFP_FILE_VERSION)
            fail("a card is refused for a reason that isn't in section 5", round);
        if (size == OFP_CARD_SIZE && must_be_readable(card))
            fail("a card that must be readable is refused", round);
        return 0;
    }
    if (size != OFP_CARD_SIZE || !must_be_readable(card))
        fail("a card that must be refused is read", round);
    if (text_size > *longest)
        *longest = text_size;

    exact = room(text_size);
    memcpy(exact, text, text_size);
    free(text);
    copy = room(size);
    memcpy(copy, card, size);
    memset(copy + 640, 0xA5, 320); /* old rubbish must not matter */
    if (ofp_write(exact, text_size, copy, size, NULL) != OFP_DONE || memcmp(copy, card, size) != 0)
        fail("the text doesn't give the same card", round);

    /* With exactly enough room it works, with one byte less it doesn't. */
    if (ofp_read(card, size, exact, text_size, &text_size) != OFP_DONE)
        fail("exactly enough room isn't enough", round);
    if (ofp_read(card, size, exact, text_size - 1, &text_size) != OFP_NO_ROOM)
        fail("too little room isn't noticed", round);
    free(exact);
    free(copy);
    return 1;
}

static uint8_t *edit_card(const struct input *from, size_t *size)
{
    static const uint8_t odd[] = { 0, 1, 0x10, 0x12, 0x20, 0x25, 0x2A, 0x2B, 0x30, 0x34, 0x40, 0x7F,
                                   0x80, 0xFF, '"', '\\' };
    uint8_t *card = room(from->size);
    unsigned edits = below(12), checksums = below(8);

    *size = from->size;
    memcpy(card, from->bytes, from->size);
    while (edits-- > 0) {
        unsigned at = below(4) != 0 ? 640 + below(320) : below(1024);
        unsigned count = below(3) != 0 ? 1 : 1 + below(40);
        uint8_t with = below(2) != 0 ? odd[below(sizeof odd)] : (uint8_t)below(256);
        int noise = below(4) == 0;
        for (; count > 0 && at < 1024; count--, at++)
            card[at] = noise ? (uint8_t)below(256) : with;
    }
    if (below(8) != 0)
        card[2] = 0x12;
    if (below(8) == 0) { /* the finished card of section 3.5; chance alone would hardly ever hit it */
        /* Low byte first, this is the checksum of XMP profile 3. High byte first, the bytes up to 895
           have the checksum 0, and then the checksum of EXPO is also right for a user profile. */
        unsigned crc = crc16(card + 832, 62), low_first = below(2);
        card[894] = (uint8_t)(low_first ? crc & 0xFFu : crc >> 8);
        card[895] = (uint8_t)(low_first ? crc >> 8 : crc & 0xFFu);
        if (below(4) == 0)
            card[894 + below(66)] ^= (uint8_t)(1u << below(8)); /* almost */
    }
    if (below(4) == 0) { /* the checksum of a user profile that no file can show */
        unsigned crc = crc16(card + 960, 62);
        card[1022] = (uint8_t)(crc & 0xFFu);
        card[1023] = (uint8_t)(crc >> 8);
    }
    if (checksums != 0) /* without right checksums almost every card would be refused at once */
        for (int i = 0; i < 5; i++)
            repair(card, i);
    if (below(64) == 0)
        *size = below(1024);
    return card;
}

/* ---- texts ---- */

static const char *const snippets[] = {
    "0", "1", "00", "0x", "0x0", "0xFFFF", "0x00000000000000000001", "65535", "65536", "4294967295",
    "4294967296", "42949672950", "99999999999999999999999", "0xFFFFFFFF", "0x100000000", "0X1F",
    "-1", "+1", "1_0", "1.0", "1e3", "true", "false", "True", "\"\"", "\"xmp\"", "\"expo\"", "\"",
    "\\", "'a'", "[", "]", "[]", "[[", "]]", "[1,2]", "[ 1 , 2 ]", "[1,]", ",", "=", " = ", ".", "#",
    " ", "\t", "\r", "\n", "\r\n", "\r\r\n", "\v", "\x7F", "\x80", "\xC3\xBC", "\xC0\x80",
    "\xED\xA0\x80", "\xF4\x90\x80\x80", "\xEF\xBB\xBF", "\xE2\x82", "\n[profile.xmp]\n",
    "\n[profile.expo]\n", "\n[[profile]]\n", "\n[xmp]\n", "\n[expo]\n", "\n[evidence]\n",
    "\n[[unknown]]\nat = 709\nbytes = [0, 0]\n", "\n[[unknown]]\nat = 958\n", "\nskip = true\n",
    "\n[[unknown]]\nat = 896\nbytes = [48, 34, 34]\n", "\n[[unknown]]\nat = 643\nbytes = [0xFB, 1]\n",
    "\n[[unknown]]\nat = 643\nbytes = [7]\n", "\n[[unknown]]\nat = 888\nbytes = [1, 2, 3]\n",
    "\nfine = true\n", "\ntck_ps = 65535\n", "\ntck_ps = 1\n", "\ntrc_ps = 1\n", "\nname = \"\"\n",
    "\nformats = \"xmp\"\n", "\npad = 0\n", "\nrevision = \"9.9\"\n", "\ncl_list = [98, 20]\n"
};

static size_t line_start(const struct input *text, size_t at)
{
    while (at > 0 && text->bytes[at - 1] != '\n')
        at--;
    return at;
}

static size_t line_end(const struct input *text, size_t at)
{
    while (at < text->size && text->bytes[at] != '\n')
        at++;
    return at < text->size ? at + 1 : at;
}

/* Replaces `cut` bytes at `at` with `size` new ones. */
static void splice(struct input *text, size_t at, size_t cut, const uint8_t *with, size_t size)
{
    uint8_t *now;
    if (cut > text->size - at)
        cut = text->size - at;
    if (text->size - cut + size > MAX_TEXT)
        return;
    now = room(text->size - cut + size);
    memcpy(now, text->bytes, at);
    memcpy(now + at, with, size);
    memcpy(now + at + size, text->bytes + at + cut, text->size - at - cut);
    free(text->bytes);
    text->bytes = now;
    text->size = text->size - cut + size;
}

static struct input edit_text(void)
{
    const struct input *from = &texts[below(text_count)];
    struct input text = { room(from->size), from->size };
    unsigned edits = below(4);

    memcpy(text.bytes, from->bytes, from->size);
    while (edits-- > 0) {
        size_t at = below(text.size + 1);
        const struct input *other = &texts[below(text_count)];
        uint8_t byte = (uint8_t)below(256);
        switch (below(9)) {
        case 0: /* one other byte */
            splice(&text, at, 1, &byte, 1);
            break;
        case 1: /* one byte more */
            splice(&text, at, 0, &byte, 1);
            break;
        case 2: /* some bytes less */
            splice(&text, at, 1 + below(8), &byte, 0);
            break;
        case 3: /* the end is missing */
            if (below(4) == 0)
                splice(&text, at, text.size, &byte, 0);
            break;
        case 4: { /* a snippet, in a line or instead of a value */
            const char *snippet = snippets[below(sizeof snippets / sizeof snippets[0])];
            size_t cut = 0;
            if (below(2) == 0) {
                while (at < text.size && text.bytes[at] != '=')
                    at++;
                at = at < text.size ? at + 1 : at;
                while (at + cut < text.size && text.bytes[at + cut] != '\n')
                    cut++;
            }
            splice(&text, at, cut, (const uint8_t *)snippet, strlen(snippet));
            break;
        }
        case 5: { /* a line less */
            size_t start = line_start(&text, at);
            splice(&text, start, line_end(&text, at) - start, &byte, 0);
            break;
        }
        case 6: { /* a line of another file */
            size_t start, other_at = below(other->size + 1);
            start = line_start(other, other_at);
            splice(&text, line_start(&text, at), 0, other->bytes + start,
                   line_end(other, other_at) - start);
            break;
        }
        case 7: { /* the rest of another file */
            size_t start = line_start(other, below(other->size + 1));
            splice(&text, line_start(&text, at), 0, other->bytes + start, other->size - start);
            break;
        }
        default: /* a very long line */
            if (below(16) == 0) {
                static uint8_t longest[70000];
                static const char fill[] = "# \"0,1x";
                memset(longest, fill[below(sizeof fill - 1)], sizeof longest);
                splice(&text, at, 0, longest, sizeof longest);
            }
            break;
        }
    }
    return text;
}

static size_t lines_of(const struct input *text)
{
    size_t lines = 1;
    for (size_t i = 0; i < text->size; i++)
        lines += text->bytes[i] == '\n';
    return lines;
}

/* Writes the text on the card. Returns 1 if it was accepted. */
static int check_write(const struct input *text, const uint8_t *before, size_t size,
                       unsigned long round, size_t *longest)
{
    uint8_t *card = room(size);
    struct ofp_place place;
    enum ofp_result result;

    memcpy(card, before, size);
    result = ofp_write(text->bytes, text->size, card, size, &place);
    if (result != OFP_DONE) {
        if (memcmp(card, before, size) != 0)
            fail("a refusal changed the card", round);
        if (place.line > lines_of(text) || (place.key != NULL && place.line == 0))
            fail("a refusal names a line that isn't there", round);
    } else {
        if (size != OFP_CARD_SIZE || memcmp(card, before, 640) != 0
            || memcmp(card + 960, before + 960, 64) != 0)
            fail("a write changed bytes outside the profile area", round);
        for (int i = 0; i < 5; i++)
            if (!block_is_right(card, i))
                fail("a checksum is wrong after a write", round);
        if (!check_read(card, size, round, longest))
            fail("our own card can't be read", round);
    }
    free(card);
    return result == OFP_DONE;
}

/* ---- edges that random edits hardly ever hit ---- */

#define SHORT_PROFILE "[[profile]]\nspeed = 6400\ncl = 40\ntrcd = 40\ntrp = 40\ntras = 80\nvdd_mv = 1100\n"
#define SHORT_FILE "ofp = \"0.1\"\n" SHORT_PROFILE

/* Something of every kind: all tables, all kinds of values, and characters of 2, 3 and 4 bytes. */
static const char everything[] =
    "# \xC3\xBC \xE2\x82\xAC \xF0\x9F\x98\x80\r\n" SHORT_FILE "name = \"A name\"\nfine = true\n"
    "cl_list = [ 28, 0x1E ,32 ]\n\t[profile.xmp] # \xE2\x82\xAC\nboost = 0x1\n"
    "[profile.expo]\nskip = false\n[xmp]\npmic = [0, 1]\npad = 0\n[expo]\nrevision = \"1.0\"\n[evidence]\nkind = \"label\"\n"
    "[[unknown]]\nat = 888\nbytes = [1, 2]\n# \xF0\x9F\x98\x80";

/* A copy that ends exactly where the text ends, so that the address sanitizer sees one byte more. */
static int try_text(const char *bytes, size_t size, size_t *longest)
{
    struct input text = { room(size), size };
    int accepted;
    memcpy(text.bytes, bytes, size);
    accepted = check_write(&text, cards[0].bytes, OFP_CARD_SIZE, 0, longest);
    free(text.bytes);
    return accepted;
}

static void check_edges(size_t *longest)
{
    /* The file may end anywhere: inside a character, a number, a text, a list or a header. */
    for (size_t size = 0; size < sizeof everything - 1; size++)
        try_text(everything, size, longest);
    if (!try_text(everything, sizeof everything - 1, longest))
        fail("the text with everything is refused", 0);

    /* Section 3: a list has 1 to 64 numbers. Only with two EXPO profiles are so many bytes free. */
    for (size_t numbers = 0; numbers <= 66; numbers++) {
        char text[1024] = SHORT_FILE SHORT_PROFILE "[[unknown]]\nat = 888\nbytes = [";
        for (size_t i = 0; i < numbers; i++)
            strcat(text, i == 0 ? "0" : ",0");
        strcat(text, "]\n");
        if (try_text(text, strlen(text), longest) != (numbers >= 1 && numbers <= 64))
            fail("a list of 1 to 64 numbers is refused, or another one accepted", 0);
    }
}

/* ---- the suite's files ---- */

static struct input load(const char *path)
{
    struct input data = { room(MAX_TEXT), 0 };
    FILE *file = fopen(path, "rb");
    uint8_t *exact;
    if (file == NULL) {
        printf("can't open %s\n", path);
        exit(1);
    }
    data.size = fread(data.bytes, 1, MAX_TEXT, file);
    fclose(file);
    exact = room(data.size);
    memcpy(exact, data.bytes, data.size);
    free(data.bytes);
    data.bytes = exact;
    return data;
}

static int hex_digit(uint8_t c)
{
    const char *digits = "0123456789ABCDEF", *found = c == 0 ? NULL : strchr(digits, c);
    return found == NULL ? -1 : (int)(found - digits);
}

static void add_card(const uint8_t *block, size_t size, unsigned block_number)
{
    uint8_t *card = room(OFP_CARD_SIZE);
    if (card_count == MAX_INPUTS || (size != 1024 && (size != 320 || card_count < 2)))
        fail("a hex file has an unexpected size", 0);
    if (size == 320) { /* of a write case: the first block is for card-a, the second for card-b */
        memcpy(card, cards[block_number & 1].bytes, OFP_CARD_SIZE);
        memcpy(card + 640, block, 320);
    } else {
        memcpy(card, block, 1024);
    }
    cards[card_count].bytes = card;
    cards[card_count++].size = OFP_CARD_SIZE;
}

static void add_hex(const struct input *hex)
{
    uint8_t block[1024];
    size_t size = 0;
    unsigned block_number = 0;

    for (size_t i = 0; i < hex->size; i++) {
        if (hex->bytes[i] == '#') { /* a comment line stands before each block */
            if (size > 0)
                add_card(block, size, block_number++);
            size = 0;
            while (i < hex->size && hex->bytes[i] != '\n')
                i++;
        } else if (i + 1 < hex->size && hex_digit(hex->bytes[i]) >= 0) {
            if (size == sizeof block)
                fail("a hex file is too long", 0);
            block[size++] = (uint8_t)(hex_digit(hex->bytes[i]) * 16 + hex_digit(hex->bytes[i + 1]));
            i++;
        }
    }
    add_card(block, size, block_number);
}

int main(int argc, char **argv)
{
    unsigned long count, reads = 0, writes = 0;
    size_t longest = 0;

    if (argc < 6) {
        puts("usage: fuzz COUNT SEED card-a.hex card-b.hex FILES...");
        return 1;
    }
    count = strtoul(argv[1], NULL, 10);
    state = (uint64_t)strtoull(argv[2], NULL, 10) * 2654435769u + 1;
    if (crc16((const uint8_t *)"123456789", 9) != 0x31C3)
        fail("crc16", 0);
    for (int i = 3; i < argc; i++) {
        struct input data = load(argv[i]);
        size_t length = strlen(argv[i]);
        if (length > 4 && strcmp(argv[i] + length - 4, ".hex") == 0) {
            add_hex(&data);
            free(data.bytes);
        } else if (text_count < MAX_INPUTS) {
            texts[text_count++] = data;
        }
    }
    printf("%lu files and %lu cards to start from\n", (unsigned long)text_count,
           (unsigned long)card_count);
    if (text_count == 0 || card_count < 2) {
        puts("that isn't enough: it needs card-a.hex, card-b.hex and at least one OFP file");
        return 1;
    }

    /*
     * Round 0: everything as it is. A crash stops the whole test.
     */
    check_edges(&longest);
    for (size_t i = 0; i < text_count; i++)
        for (size_t c = 0; c < 2; c++)
            check_write(&texts[i], cards[c].bytes, OFP_CARD_SIZE, 0, &longest);
    for (size_t i = 0; i < card_count; i++)
        check_read(cards[i].bytes, OFP_CARD_SIZE, 0, &longest);

    for (unsigned long round = 1; round <= count; round++) {
        size_t size;
        uint8_t *card = edit_card(&cards[below(card_count)], &size);
        if (round % 2 == 0) {
            reads += (unsigned long)check_read(card, size, round, &longest);
        } else {
            struct input text = edit_text();
            writes += (unsigned long)check_write(&text, card, size, round, &longest);
            free(text.bytes);
        }
        free(card);
    }
    printf("%lu inputs: %lu cards read, %lu files written, the longest text has %lu bytes, no failure\n",
           count, reads, writes, (unsigned long)longest);
    return 0;
}
