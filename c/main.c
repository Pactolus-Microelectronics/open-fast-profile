/* SPDX-License-Identifier: Apache-2.0 */
/*
 * The command-line program of SPEC.md section 9:
 *
 *   ofp write FILE CARD_IN CARD_OUT
 *   ofp read  CARD_IN FILE_OUT
 *
 * Exit code 0: done. 2: refused, because of the file, the card, too little memory for a long file, or
 * an output file that is also an input. 1: wrong use, or a file can't be read or written. Whatever goes
 * wrong, an old output file stays as it was: see save().
 *
 * Contents: 1 what differs between Windows and other systems, 2 loading and saving, 3 the commands.
 */
#ifdef _WIN32
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS /* Microsoft's headers call the normal C functions deprecated */
#endif
#define WIN32_LEAN_AND_MEAN
#else
#define _XOPEN_SOURCE 700 /* -std=c99 hides everything but C itself, for example stat() */
#define _FILE_OFFSET_BITS 64 /* or stat() fails for a large file number on 32-bit Linux */
#endif

#include "ofp.h"

#include <stdio.h>
#include <stdlib.h>

/* ---- 1. What differs between Windows and other systems ---------------------------------------- */

#ifdef _WIN32

#include <windows.h>

#include <io.h>
#include <shellapi.h>
#ifdef _MSC_VER
#pragma comment(lib, "shell32") /* has CommandLineToArgvW(); MinGW links it anyway */
#endif

/*
 * Windows gives main() its words in an old 8-bit alphabet, and turns a letter that this alphabet
 * lacks into a similar one. An s with a cedilla becomes a plain s, and that can be the name of
 * another file. So we ask for the words again, and keep every path in the 16-bit letters that Windows
 * itself uses.
 */
typedef wchar_t letter;

static letter **get_words(int *count, char **argv)
{
    (void)argv;
    return CommandLineToArgvW(GetCommandLineW(), count);
}

static FILE *open_old(const letter *path) { return _wfopen(path, L"rb"); }
static FILE *create_new(const letter *path) { return _wfopen(path, L"wbx"); }
static void remove_file(const letter *path) { DeleteFileW(path); }
static int reach_disk(FILE *file) { return _commit(_fileno(file)) == 0; }

/* Paths are copied for this, because elsewhere the real path has to be found first. */
static letter *find_target(const letter *path) { return _wcsdup(path); }

/* Fails for a folder, for a read-only file, and while another program uses the old file. */
static int replace(const letter *old, const letter *fresh)
{
    return MoveFileExW(fresh, old, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0;
}

static int identify(const letter *path, BY_HANDLE_FILE_INFORMATION *info)
{
    HANDLE file = CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                              OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
    int ok = file != INVALID_HANDLE_VALUE && GetFileInformationByHandle(file, info) != 0;
    if (file != INVALID_HANDLE_VALUE)
        CloseHandle(file);
    return ok;
}

/* Compares the files, not the names: "card.bin", "CARD.BIN" and "./card.bin" can be the same one. */
static int is_same_file(const letter *a, const letter *b)
{
    BY_HANDLE_FILE_INFORMATION one, two;
    return identify(a, &one) && identify(b, &two)
           && one.dwVolumeSerialNumber == two.dwVolumeSerialNumber
           && one.nFileIndexHigh == two.nFileIndexHigh && one.nFileIndexLow == two.nFileIndexLow;
}

/*
 * In the alphabet of the console, so that a person can read it there; UTF-8 without a console. A
 * letter that this alphabet lacks becomes "?", and never a similar letter: that would be the name of
 * another file. UTF-8 has every letter, and Windows refuses the flag there.
 */
static void print_path(const letter *path)
{
    char text[2048];
    UINT console = GetConsoleOutputCP(), alphabet = console != 0 ? console : CP_UTF8;
    DWORD flags = alphabet == CP_UTF8 ? 0 : WC_NO_BEST_FIT_CHARS;
    int size = WideCharToMultiByte(alphabet, flags, path, -1, text, sizeof text, NULL, NULL);
    fputs(size > 0 ? text : "(a name that can't be shown here)", stderr);
}

#else

#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef char letter;

static letter **get_words(int *count, char **argv)
{
    (void)count;
    return argv;
}

static FILE *open_old(const letter *path) { return fopen(path, "rb"); }
static FILE *create_new(const letter *path) { return fopen(path, "wbx"); }
static void remove_file(const letter *path) { remove(path); }
static int reach_disk(FILE *file) { return fsync(fileno(file)) == 0; }

/* The end of a chain of links, because replace() would put a file in the place of the link. */
static letter *find_target(const letter *path)
{
    letter *real = realpath(path, NULL);
    return real != NULL ? real : strdup(path); /* there is no such file yet */
}

/*
 * rename() only asks if the folder may be changed. So it would also replace a read-only file, and
 * for root even /dev/null. We refuse both.
 */
static int replace(const letter *old, const letter *fresh)
{
    struct stat info;
    if (stat(old, &info) == 0 && (!S_ISREG(info.st_mode) || access(old, W_OK) != 0))
        return 0;
    return rename(fresh, old) == 0;
}

/* Compares the files, not the names: "card.bin" and "./card.bin" are the same one. */
static int is_same_file(const letter *a, const letter *b)
{
    struct stat one, two;
    return stat(a, &one) == 0 && stat(b, &two) == 0 && one.st_dev == two.st_dev
           && one.st_ino == two.st_ino;
}

static void print_path(const letter *path) { fputs(path, stderr); }

#endif

/* ---- 2. Loading and saving --------------------------------------------------------------------- */

enum { EXIT_DONE = 0, EXIT_TROUBLE = 1, EXIT_REFUSED = 2 };

struct data {
    uint8_t *bytes;
    size_t size;
};

/* Always returns 0, so that a function can say what is wrong and fail in one line. */
static int complain(const char *what, const letter *path, const char *why)
{
    fprintf(stderr, "ofp: %s ", what);
    print_path(path);
    fprintf(stderr, "%s\n", why);
    return 0;
}

/*
 * Reads a whole file. An OFP file has no size limit, so the memory grows as needed. If there isn't
 * enough, that is a refusal (section 3), and `code` becomes EXIT_REFUSED.
 */
static int load(const letter *path, struct data *data, int *code)
{
    size_t room = 0;
    FILE *file = open_old(path);

    data->bytes = NULL;
    data->size = 0;
    if (file == NULL)
        return complain("can't open", path, "");
    while (!feof(file) && !ferror(file)) {
        if (data->size == room) {
            size_t more = room == 0 ? 65536 : room * 2;
            uint8_t *bigger = more > room ? realloc(data->bytes, more) : NULL;
            if (bigger == NULL) {
                *code = EXIT_REFUSED;
                break;
            }
            data->bytes = bigger;
            room = more;
        }
        data->size += fread(data->bytes + data->size, 1, room - data->size, file);
    }
    if (ferror(file) || !feof(file)) {
        fclose(file);
        free(data->bytes);
        if (*code == EXIT_REFUSED)
            return complain("refused:", path, ": there isn't enough memory for such a long file");
        return complain("can't read", path, "");
    }
    fclose(file);
    return 1;
}

static letter *add_ending(const letter *path, const char *ending)
{
    size_t size = 0, i = 0;
    letter *longer;
    while (path[size] != 0)
        size++;
    longer = malloc((size + 8) * sizeof *longer); /* room for up to 7 letters and the final 0 */
    if (longer == NULL)
        return NULL;
    for (i = 0; i < size; i++)
        longer[i] = path[i];
    for (i = 0; i < 7 && ending[i] != '\0'; i++)
        longer[size + i] = (letter)ending[i];
    longer[size + i] = 0;
    return longer;
}

/*
 * Writes a whole file, or changes nothing. The old file may be the only copy of a card. So the bytes
 * first go to a new file next to it, and that one takes its place when it is complete and on the
 * disk. A full disk or a pulled plug can't leave half a card behind.
 */
static int save(const letter *path, const uint8_t *bytes, size_t size)
{
    letter *target = find_target(path);
    letter *fresh = target != NULL ? add_ending(target, ".new") : NULL;
    FILE *file = fresh != NULL ? create_new(fresh) : NULL; /* never touches a file that exists */
    int ok = 0;

    if (fresh == NULL) {
        complain("no memory to write", path, "");
    } else if (file == NULL) {
        complain("can't create", fresh, " (if it is left over from an earlier run, delete it)");
    } else {
        ok = fwrite(bytes, 1, size, file) == size;
        ok = fflush(file) == 0 && reach_disk(file) && ok;
        ok = fclose(file) == 0 && ok;
        ok = ok && replace(target, fresh);
        if (!ok) {
            complain("can't write", path, "");
            remove_file(fresh);
        }
    }
    free(fresh);
    free(target);
    return ok;
}

/* ---- 3. The commands --------------------------------------------------------------------------- */

static int refused(const letter *path, const struct ofp_place *place, enum ofp_result result)
{
    fputs("ofp: refused: ", stderr);
    print_path(path);
    if (place->line != 0)
        fprintf(stderr, ", line %lu", (unsigned long)place->line);
    if (place->key != NULL)
        fprintf(stderr, ", key %s", place->key);
    fprintf(stderr, ": %s\n", ofp_explain(result));
    return EXIT_REFUSED;
}

static int do_write(const letter *file_path, const letter *card_path, const letter *out_path)
{
    struct data file, card;
    int code = EXIT_TROUBLE;

    if (is_same_file(out_path, file_path) || is_same_file(out_path, card_path)) {
        complain("refused:", out_path, ": input and output are the same file");
        return EXIT_REFUSED;
    }
    if (!load(file_path, &file, &code))
        return code;
    if (load(card_path, &card, &code)) {
        struct ofp_place place;
        enum ofp_result result = ofp_write(file.bytes, file.size, card.bytes, card.size, &place);
        if (result != OFP_DONE)
            code = refused(result < OFP_FILE_VERSION ? card_path : file_path, &place, result);
        else if (save(out_path, card.bytes, card.size))
            code = EXIT_DONE;
        free(card.bytes);
    }
    free(file.bytes);
    return code;
}

static int do_read(const letter *card_path, const letter *out_path)
{
    static uint8_t text[OFP_FILE_MAX];
    static const struct ofp_place nowhere = { 0, NULL };
    struct data card;
    size_t size = 0;
    int code = EXIT_TROUBLE;

    if (is_same_file(out_path, card_path)) {
        complain("refused:", out_path, ": input and output are the same file");
        return EXIT_REFUSED;
    }
    if (load(card_path, &card, &code)) {
        enum ofp_result result = ofp_read(card.bytes, card.size, text, sizeof text, &size);
        if (result != OFP_DONE)
            code = refused(card_path, &nowhere, result);
        else if (save(out_path, text, size))
            code = EXIT_DONE;
        if (code == EXIT_DONE && ofp_has_hidden_profile(card.bytes, card.size))
            complain("warning:", card_path,
                     ": bytes 960-1023 hold an XMP user profile that the file doesn't show");
        free(card.bytes);
    }
    return code;
}

static int is_word(const letter *given, const char *word)
{
    while (*word != '\0' && *given == (letter)*word) {
        given++;
        word++;
    }
    return *word == '\0' && *given == 0;
}

int main(int argc, char **argv)
{
    letter **words = get_words(&argc, argv);
    if (words != NULL && argc == 5 && is_word(words[1], "write"))
        return do_write(words[2], words[3], words[4]);
    if (words != NULL && argc == 4 && is_word(words[1], "read"))
        return do_read(words[2], words[3]);
    fputs("usage: ofp write FILE CARD_IN CARD_OUT\n"
          "       ofp read  CARD_IN FILE_OUT\n", stderr);
    return EXIT_TROUBLE;
}
