/* SPDX-License-Identifier: Apache-2.0 */
/*
 * The command-line program of SPEC.md section 9:
 *
 *   ofp write FILE CARD_IN CARD_OUT
 *   ofp read  CARD_IN FILE_OUT
 *
 * Exit code 0: done. 2: the file or the card is refused. 1: wrong use, or a file can't be read or
 * written. The output file is opened only after everything has worked, so a refusal never leaves one.
 */
#include "ofp.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { EXIT_DONE = 0, EXIT_TROUBLE = 1, EXIT_REFUSED = 2 };

struct data {
    uint8_t *bytes;
    size_t size;
};

/* Reads a whole file. An OFP file has no size limit, so the memory grows as needed. */
static int load(const char *path, struct data *data)
{
    size_t room = 0;
    FILE *file = fopen(path, "rb"); /* "b": Windows must not touch line ends or byte 0x1A */

    data->bytes = NULL;
    data->size = 0;
    if (file == NULL) {
        fprintf(stderr, "ofp: can't open %s\n", path);
        return 0;
    }
    while (!feof(file) && !ferror(file)) {
        if (data->size == room) {
            size_t more = room == 0 ? 65536 : room * 2;
            uint8_t *bigger = more > room ? realloc(data->bytes, more) : NULL;
            if (bigger == NULL)
                break;
            data->bytes = bigger;
            room = more;
        }
        data->size += fread(data->bytes + data->size, 1, room - data->size, file);
    }
    if (ferror(file) || !feof(file)) {
        fprintf(stderr, "ofp: can't read %s\n", path);
        fclose(file);
        free(data->bytes);
        data->bytes = NULL;
        return 0;
    }
    fclose(file);
    return 1;
}

/* Writes a whole file. If that fails halfway, no half file stays behind. */
static int save(const char *path, const uint8_t *bytes, size_t size)
{
    FILE *file = fopen(path, "wb");
    int ok;

    if (file == NULL) {
        fprintf(stderr, "ofp: can't create %s\n", path);
        return 0;
    }
    ok = fwrite(bytes, 1, size, file) == size;
    ok = fclose(file) == 0 && ok; /* the last bytes may only reach the disk here */
    if (!ok) {
        fprintf(stderr, "ofp: can't write %s\n", path);
        remove(path);
    }
    return ok;
}

static int refused(const char *path, size_t line, enum ofp_result result)
{
    if (line != 0)
        fprintf(stderr, "ofp: refused: %s, line %lu: %s\n", path, (unsigned long)line,
                ofp_explain(result));
    else
        fprintf(stderr, "ofp: refused: %s: %s\n", path, ofp_explain(result));
    return EXIT_REFUSED;
}

static int do_write(const char *file_path, const char *card_path, const char *out_path)
{
    struct data file, card;
    int code = EXIT_TROUBLE;

    if (!load(file_path, &file))
        return code;
    if (load(card_path, &card)) {
        size_t line = 0;
        enum ofp_result result = ofp_write(file.bytes, file.size, card.bytes, card.size, &line);
        if (result != OFP_DONE)
            code = refused(result < OFP_FILE_VERSION ? card_path : file_path, line, result);
        else if (save(out_path, card.bytes, card.size))
            code = EXIT_DONE;
        free(card.bytes);
    }
    free(file.bytes);
    return code;
}

static int do_read(const char *card_path, const char *out_path)
{
    static uint8_t text[OFP_FILE_MAX];
    struct data card;
    size_t size = 0;
    int code = EXIT_TROUBLE;

    if (load(card_path, &card)) {
        enum ofp_result result = ofp_read(card.bytes, card.size, text, sizeof text, &size);
        if (result != OFP_DONE)
            code = refused(card_path, 0, result);
        else if (save(out_path, text, size))
            code = EXIT_DONE;
        free(card.bytes);
    }
    return code;
}

int main(int argc, char **argv)
{
    if (argc == 5 && strcmp(argv[1], "write") == 0)
        return do_write(argv[2], argv[3], argv[4]);
    if (argc == 4 && strcmp(argv[1], "read") == 0)
        return do_read(argv[2], argv[3]);
    fputs("usage: ofp write FILE CARD_IN CARD_OUT\n"
          "       ofp read  CARD_IN FILE_OUT\n", stderr);
    return EXIT_TROUBLE;
}
