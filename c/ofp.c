/*
 * Open Fast Profile (OFP) 0.1 in C99. "Section" always means a section of SPEC.md.
 *
 * How it works:
 *
 *   ofp_write:  file --parse--> struct settings_file --build--> 320 bytes --> card
 *   ofp_read:   card --describe--> struct settings_file --print--> file
 *
 * The reader also calls build(). Every byte that comes out differently from the card is a byte that
 * no key describes, so it goes into [[unknown]]. This way the reader can't forget a byte.
 *
 * Contents: 1 the keys, 2 the settings, 3 bytes and checksums, 4 the rules for missing keys,
 * 5 building the bytes, 6 reading the text, 7 describing a card, 8 printing the text, 9 the two
 * public functions.
 */
#include "ofp.h"

#include <stdbool.h>

/* The profile area, section 2. Positions in this file are positions on the card, as in SPEC.md. */
#define AREA 640u
#define AREA_SIZE 320u
#define AREA_END (AREA + AREA_SIZE)
#define IN_AREA(position) ((position) - AREA)

#define XMP_HEADER 640u
#define XMP_PROFILE(n) (704u + 64u * (n))
#define EXPO_BLOCK 832u
#define EXPO_PROFILE(n) (EXPO_BLOCK + 10u + 40u * (n))

#define NAME_SIZE 16u
#define LIST_MAX 64u    /* section 3: a list has 1 to 64 numbers */
#define TIMING_MAX 65535u /* every timing is stored as a 16-bit number */

/* ---- 1. The keys (sections 3.1 to 3.6) ------------------------------------------------------ */

enum table { TOP, PROFILE, PROFILE_XMP, PROFILE_EXPO, XMP, EXPO, UNKNOWN, EVIDENCE, TABLE_COUNT };

static const char *const headers[TABLE_COUNT] = {
    "", "[[profile]]", "[profile.xmp]", "[profile.expo]", "[xmp]", "[expo]", "[[unknown]]",
    "[evidence]"
};

/*
 * The settings of a profile come first. Their order matters twice:
 * - a rule for a missing key only uses keys that stand before it, so one pass is enough;
 * - NINE and FINER are in the order in which EXPO stores them.
 */
enum key {
    SPEED, CL, TRCD, TRP, TRAS, VDD, /* the required ones */
    VDDQ, VPP, VMC, TCK_PS,
    TAA_PS, TRCD_PS, TRP_PS, TRAS_PS, TRC_PS, TWR_PS, TRFC1_NS, TRFC2_NS, TRFCSB_NS,
    FINE,
    TRRD_L_PS, TCCD_L_PS, TCCD_L_WR_PS, TCCD_L_WR2_PS, TFAW_PS, TCCD_L_WTR_PS, TCCD_S_WTR_PS,
    TRTP_PS,
    CL_LIST, COMMAND_RATE, BOOST, SKIP,
    SETTING_COUNT,
    /* the keys that aren't settings of a profile */
    NAME = SETTING_COUNT, VERSION, FORMATS, PMIC, PAD, REVISION, AT, BYTES, KIND, BY, DATE, SOURCE,
    NOTE,
    KEY_COUNT
};

#define LAST_REQUIRED VDD
#define NINE TAA_PS     /* the nine timings that both formats store in the same order */
#define NINE_COUNT 9u
#define FINER TRRD_L_PS /* the eight finer timings */
#define FINER_COUNT 8u

enum kind { NUMBER, TRUTH, TEXT, LIST };

/* Where a key may stand: one bit for each table. */
#define IN(table) (1u << (table))
#define ANY_PROFILE (IN(PROFILE) | IN(PROFILE_XMP) | IN(PROFILE_EXPO))
#define XMP_ONLY (IN(PROFILE) | IN(PROFILE_XMP))

struct key_rule {
    const char *name;
    uint8_t tables;
    uint8_t kind;
    uint16_t min, max, step; /* for a number, and for each number of a list */
};

static const struct key_rule key_rules[KEY_COUNT] = {
    [SPEED] = { "speed", ANY_PROFILE, NUMBER, 3200, 12800, 1 },
    [CL] = { "cl", ANY_PROFILE, NUMBER, 20, 98, 2 },
    [TRCD] = { "trcd", ANY_PROFILE, NUMBER, 1, 999, 1 },
    [TRP] = { "trp", ANY_PROFILE, NUMBER, 1, 999, 1 },
    [TRAS] = { "tras", ANY_PROFILE, NUMBER, 1, 999, 1 },
    [VDD] = { "vdd_mv", ANY_PROFILE, NUMBER, 1000, 1500, 50 },
    [VDDQ] = { "vddq_mv", ANY_PROFILE, NUMBER, 1000, 1500, 50 },
    [VPP] = { "vpp_mv", ANY_PROFILE, NUMBER, 1500, 2100, 50 },
    [VMC] = { "vmc_mv", XMP_ONLY, NUMBER, 1000, 1500, 50 },
    [TCK_PS] = { "tck_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TAA_PS] = { "taa_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRCD_PS] = { "trcd_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRP_PS] = { "trp_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRAS_PS] = { "tras_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRC_PS] = { "trc_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TWR_PS] = { "twr_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRFC1_NS] = { "trfc1_ns", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRFC2_NS] = { "trfc2_ns", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRFCSB_NS] = { "trfcsb_ns", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [FINE] = { "fine", ANY_PROFILE, TRUTH, 0, 1, 1 },
    [TRRD_L_PS] = { "trrd_l_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TCCD_L_PS] = { "tccd_l_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TCCD_L_WR_PS] = { "tccd_l_wr_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TCCD_L_WR2_PS] = { "tccd_l_wr2_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TFAW_PS] = { "tfaw_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TCCD_L_WTR_PS] = { "tccd_l_wtr_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TCCD_S_WTR_PS] = { "tccd_s_wtr_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [TRTP_PS] = { "trtp_ps", ANY_PROFILE, NUMBER, 1, 65535, 1 },
    [CL_LIST] = { "cl_list", XMP_ONLY, LIST, 20, 98, 2 },
    [COMMAND_RATE] = { "command_rate", XMP_ONLY, NUMBER, 0, 3, 1 },
    [BOOST] = { "boost", XMP_ONLY, NUMBER, 0, 255, 1 },
    [SKIP] = { "skip", IN(PROFILE_XMP) | IN(PROFILE_EXPO), TRUTH, 0, 1, 1 },
    [NAME] = { "name", IN(PROFILE), TEXT, 0, 0, 1 },
    [VERSION] = { "ofp", IN(TOP), TEXT, 0, 0, 1 },
    [FORMATS] = { "formats", IN(TOP), TEXT, 0, 0, 1 },
    [PMIC] = { "pmic", IN(XMP), LIST, 0, 255, 1 },
    [PAD] = { "pad", IN(XMP), NUMBER, 0, 32, 32 },
    [REVISION] = { "revision", IN(EXPO), TEXT, 0, 0, 1 },
    [AT] = { "at", IN(UNKNOWN), NUMBER, 640, 959, 1 },
    [BYTES] = { "bytes", IN(UNKNOWN), LIST, 0, 255, 1 },
    [KIND] = { "kind", IN(EVIDENCE), TEXT, 0, 0, 1 },
    [BY] = { "by", IN(EVIDENCE), TEXT, 0, 0, 1 },
    [DATE] = { "date", IN(EVIDENCE), TEXT, 0, 0, 1 },
    [SOURCE] = { "source", IN(EVIDENCE), TEXT, 0, 0, 1 },
    [NOTE] = { "note", IN(EVIDENCE), TEXT, 0, 0, 1 }
};

/* ---- 2. The settings: what a file says, and nothing that the rules add ---------------------- */

enum format { FORMAT_XMP, FORMAT_EXPO, FORMAT_COUNT };

struct settings {
    bool has[SETTING_COUNT];
    uint16_t value[SETTING_COUNT]; /* a truth value is 0 or 1; CL_LIST uses cl_bits instead */
    uint8_t cl_bits[5];            /* the 40 bits of section 4.2, positions 7-11 */
};

struct profile {
    uint8_t name[NAME_SIZE];
    uint8_t name_size;
    struct settings shared;               /* [[profile]] */
    struct settings only[FORMAT_COUNT];   /* [profile.xmp] and [profile.expo] */
};

struct settings_file {
    bool wants[FORMAT_COUNT]; /* the key "formats" */
    unsigned profiles;        /* how many [[profile]] there are, 0 to 2 */
    struct profile profile[2];
    bool has_pmic;
    uint8_t pmic[2];
    uint8_t pad;
    uint8_t revision; /* as stored: first digit x 16 + second digit */
    /*
     * All [[unknown]] together, as a layer over the profile area. A file may have any number of
     * them, and a later one wins (section 3.5), so a layer is simpler than a list and never full.
     */
    bool has_unknown[AREA_SIZE];
    uint8_t unknown[AREA_SIZE];
};

static void clear(void *memory, size_t size)
{
    uint8_t *bytes = memory;
    for (size_t i = 0; i < size; i++)
        bytes[i] = 0;
}

static void start_file(struct settings_file *file)
{
    clear(file, sizeof *file);
    /* the column "If missing" of sections 3.1 and 3.4 */
    file->wants[FORMAT_XMP] = true;
    file->wants[FORMAT_EXPO] = true;
    file->pad = 32;
    file->revision = 0x10;
}

/* ---- 3. Bytes and checksums ------------------------------------------------------------------ */

static uint32_t get16(const uint8_t *from)
{
    return (uint32_t)from[0] | (uint32_t)from[1] << 8;
}

static void put16(uint8_t *to, uint32_t value)
{
    to[0] = (uint8_t)(value & 0xFFu);
    to[1] = (uint8_t)(value >> 8 & 0xFFu);
}

/* Section 4.4: CRC-16/XMODEM. */
static uint32_t checksum(const uint8_t *from, size_t size)
{
    uint32_t crc = 0;
    for (size_t i = 0; i < size; i++) {
        crc ^= (uint32_t)from[i] << 8;
        for (int bit = 0; bit < 8; bit++)
            crc = (crc & 0x8000u) ? (crc << 1 ^ 0x1021u) & 0xFFFFu : crc << 1;
    }
    return crc;
}

/* The four blocks of section 4.4. The checksum follows right after the bytes it covers. */
static const struct { uint16_t from, size; } blocks[4] = {
    { 640, 62 }, { 704, 62 }, { 768, 62 }, { 832, 126 }
};

/* Section 3.5: the voltages, which [[unknown]] must not touch. */
static bool is_voltage(uint32_t position)
{
    static const uint16_t voltages[14] = { 704, 705, 706, 708, 768, 769, 770, 772,
                                           842, 843, 844, 882, 883, 884 };
    for (size_t i = 0; i < 14; i++)
        if (position == voltages[i])
            return true;
    return false;
}

static bool is_checksum(uint32_t position)
{
    for (size_t i = 0; i < 4; i++) {
        uint32_t at = (uint32_t)blocks[i].from + blocks[i].size;
        if (position == at || position == at + 1)
            return true;
    }
    return false;
}

/* Section 4.1. */
static uint8_t voltage_to_byte(uint32_t mv)
{
    return (uint8_t)(mv / 1000 * 32 + mv % 1000 / 50);
}

/*
 * The other way round: tries every voltage that the key allows. 0 means that none fits.
 * Trying them all also refuses a byte such as 0x34, a second spelling of 2.00 V that the writer
 * would turn into 0x40.
 */
static uint32_t byte_to_voltage(uint8_t byte, enum key key)
{
    const struct key_rule *rule = &key_rules[key];
    for (uint32_t mv = rule->min; mv <= rule->max; mv += rule->step)
        if (voltage_to_byte(mv) == byte)
            return mv;
    return 0;
}

/* The first paragraph of section 4. The profile area isn't checked: it may hold anything. */
static enum ofp_result check_card(const uint8_t *card, size_t size)
{
    if (size != OFP_CARD_SIZE)
        return OFP_CARD_SIZE_WRONG;
    if (card[2] != 0x12)
        return OFP_CARD_NOT_DDR5;
    if (checksum(card, 510) != get16(card + 510))
        return OFP_CARD_BASE_CHECKSUM;
    return OFP_DONE;
}

/* ---- 4. The rules for missing keys (section 3.2) --------------------------------------------- */

/* One profile in one format, with a value for every key. */
struct values {
    uint32_t v[SETTING_COUNT];
    uint8_t cl_bits[5];
};

static void set_cl_bit(uint8_t *cl_bits, uint32_t cl)
{
    uint32_t bit = (cl - 20) / 2; /* cl is 20 to 98, so this is 0 to 39 */
    cl_bits[bit / 8] = (uint8_t)(cl_bits[bit / 8] | 1u << bit % 8);
}

/*
 * The column "If missing" for one key that isn't required. `v` has the keys before it.
 * The largest result is 255 x 2000000, so 32 bits are always enough. It can be more than 65535:
 * resolve() refuses that, but only where the value is written.
 */
static uint32_t by_rule(enum key key, const uint32_t *v, enum format format, const uint8_t *card)
{
    switch (key) {
    case VDDQ: return v[VDD];
    case VPP: return 1800;
    case VMC: return 1100;
    case TCK_PS: return 2000000u / v[SPEED];
    case TAA_PS: return v[CL] * v[TCK_PS];
    case TRCD_PS: return v[TRCD] * v[TCK_PS];
    case TRP_PS: return v[TRP] * v[TCK_PS];
    case TRAS_PS: return v[TRAS] * v[TCK_PS];
    case TRC_PS: return v[TRAS_PS] + v[TRP_PS];
    case TWR_PS: return get16(card + 40);
    case TRFC1_NS: return get16(card + 42);
    case TRFC2_NS: return get16(card + 44);
    case TRFCSB_NS: return get16(card + 46);
    case FINE: return format == FORMAT_EXPO;
    case TRRD_L_PS: return get16(card + 70);
    case TCCD_L_PS: return get16(card + 73);
    case TCCD_L_WR_PS: return get16(card + 76);
    case TCCD_L_WR2_PS: return get16(card + 79);
    case TFAW_PS: return card[84] * 2000000u / v[SPEED]; /* one byte; divides once */
    case TCCD_L_WTR_PS: return get16(card + 85);
    case TCCD_S_WTR_PS: return get16(card + 88);
    case TRTP_PS: return get16(card + 91);
    case COMMAND_RATE: return 2;
    default: return 0; /* BOOST and SKIP; CL_LIST has no number */
    }
}

static bool is_finer(enum key key)
{
    return key >= FINER && key < FINER + FINER_COUNT;
}

/*
 * Section 3.3: the table of the format first, then [[profile]], then the rule, for each key alone.
 * Call it only for a profile that is written: only there a missing key or a large timing matters.
 */
static enum ofp_result resolve(const struct profile *profile, enum format format,
                               const uint8_t *card, struct values *out)
{
    clear(out, sizeof *out);
    for (enum key key = 0; key < SETTING_COUNT; key++) {
        const struct settings *from = NULL;
        if (profile->only[format].has[key])
            from = &profile->only[format];
        else if (profile->shared.has[key])
            from = &profile->shared;

        if (key == CL_LIST) {
            if (from == NULL)
                set_cl_bit(out->cl_bits, out->v[CL]);
            for (size_t i = 0; from != NULL && i < 5; i++)
                out->cl_bits[i] = from->cl_bits[i];
        } else if (from != NULL) {
            out->v[key] = from->value[key];
        } else if (key <= LAST_REQUIRED) {
            return OFP_FILE_KEY_MISSING;
        } else {
            out->v[key] = by_rule(key, out->v, format, card);
        }

        /* Section 3.3: a finer timing matters only if "fine" is true. */
        if (out->v[key] > TIMING_MAX && (!is_finer(key) || out->v[FINE] != 0))
            return OFP_FILE_TIMING;
    }
    return OFP_DONE;
}

/* ---- 5. Building the 320 bytes (section 4) --------------------------------------------------- */

/* The eight groups of XMP positions 31-54, each with the card byte that follows the number. */
static const struct { uint8_t key, card_byte; } xmp_finer[FINER_COUNT] = {
    { TRRD_L_PS, 72 }, { TCCD_L_WR_PS, 78 }, { TCCD_L_WR2_PS, 81 }, { TCCD_L_WTR_PS, 87 },
    { TCCD_S_WTR_PS, 90 }, { TCCD_L_PS, 75 }, { TRTP_PS, 93 }, { TFAW_PS, 84 }
};

static bool is_written(const struct settings_file *file, unsigned n, enum format format)
{
    const struct settings *only = &file->profile[n].only[format];
    return file->wants[format] && n < file->profiles && !(only->has[SKIP] && only->value[SKIP]);
}

static void put_nine(uint8_t *to, const uint32_t *v)
{
    for (unsigned i = 0; i < NINE_COUNT; i++)
        put16(to + 2 * i, v[NINE + i]);
}

/* Section 4.2, second table. `to` has 64 bytes, all 0. */
static void build_xmp_profile(uint8_t *to, const struct values *values, const uint8_t *card)
{
    const uint32_t *v = values->v;
    to[0] = voltage_to_byte(v[VPP]);
    to[1] = voltage_to_byte(v[VDD]);
    to[2] = voltage_to_byte(v[VDDQ]);
    to[4] = voltage_to_byte(v[VMC]);
    put16(to + 5, v[TCK_PS]);
    for (size_t i = 0; i < 5; i++)
        to[7 + i] = values->cl_bits[i];
    put_nine(to + 13, v);
    for (size_t i = 0; v[FINE] != 0 && i < FINER_COUNT; i++) {
        put16(to + 31 + 3 * i, v[xmp_finer[i].key]);
        to[31 + 3 * i + 2] = card[xmp_finer[i].card_byte];
    }
    to[59] = (uint8_t)v[BOOST];
    to[60] = (uint8_t)v[COMMAND_RATE];
}

/* Section 4.3, second table. `to` has 40 bytes, all 0. */
static void build_expo_profile(uint8_t *to, const uint32_t *v)
{
    to[0] = voltage_to_byte(v[VDD]);
    to[1] = voltage_to_byte(v[VDDQ]);
    to[2] = voltage_to_byte(v[VPP]);
    put16(to + 4, v[TCK_PS]);
    put_nine(to + 6, v);
    for (unsigned i = 0; v[FINE] != 0 && i < FINER_COUNT; i++)
        put16(to + 24 + 2 * i, v[FINER + i]);
}

/* Section 4.2, first table, without position 3. */
static void build_xmp_header(uint8_t *to, const struct settings_file *file, const uint8_t *card)
{
    static const uint8_t start[3] = { 0x0C, 0x4A, 0x30 };
    static const uint8_t not_confirmed[3] = { 0x01, 0x03, 0x12 };
    for (size_t i = 0; i < 3; i++) {
        to[i] = start[i];
        to[7 + i] = not_confirmed[i];
    }
    to[5] = file->has_pmic ? file->pmic[0] : card[198];
    to[6] = file->has_pmic ? file->pmic[1] : card[199];
    for (unsigned n = 0; n < 3; n++) {
        bool named = n < 2 && is_written(file, n, FORMAT_XMP);
        for (size_t i = 0; i < NAME_SIZE; i++)
            to[14 + NAME_SIZE * n + i] = named && i < file->profile[n].name_size
                                             ? file->profile[n].name[i]
                                             : file->pad;
    }
}

/* Builds the whole profile area. `card` is only read: some values come from its public half. */
static enum ofp_result build(const struct settings_file *file, const uint8_t *card,
                             uint8_t area[AREA_SIZE])
{
    struct values values;

    clear(area, AREA_SIZE);
    if (file->wants[FORMAT_XMP])
        build_xmp_header(area + IN_AREA(XMP_HEADER), file, card);
    if (file->wants[FORMAT_EXPO]) {
        static const char letters[4] = { 'E', 'X', 'P', 'O' };
        for (size_t i = 0; i < 4; i++)
            area[IN_AREA(EXPO_BLOCK) + i] = (uint8_t)letters[i];
        area[IN_AREA(EXPO_BLOCK) + 4] = file->revision;
    }

    for (enum format format = 0; format < FORMAT_COUNT; format++) {
        bool any = false;
        for (unsigned n = 0; n < 2; n++) {
            if (!is_written(file, n, format))
                continue;
            enum ofp_result result = resolve(&file->profile[n], format, card, &values);
            if (result != OFP_DONE)
                return result;
            any = true;
            if (format == FORMAT_XMP) {
                build_xmp_profile(area + IN_AREA(XMP_PROFILE(n)), &values, card);
                area[IN_AREA(XMP_HEADER) + 3] |= n == 0 ? 1 : 2;
            } else {
                build_expo_profile(area + IN_AREA(EXPO_PROFILE(n)), values.v);
                area[IN_AREA(EXPO_BLOCK) + 5] |= n == 0 ? 0x03 : 0x30;
                if (values.v[FINE] != 0)
                    area[IN_AREA(EXPO_BLOCK) + 6] |= n == 0 ? 1 : 16;
            }
        }
        if (file->wants[format] && !any)
            return OFP_FILE_SKIPPED;
    }

    /* Section 3.5: the unknown bytes after all others. Section 4.4: the checksums last. */
    for (size_t i = 0; i < AREA_SIZE; i++)
        if (file->has_unknown[i])
            area[i] = file->unknown[i];
    for (size_t i = 0; i < 4; i++) {
        uint8_t *from = area + IN_AREA(blocks[i].from);
        put16(from + blocks[i].size, checksum(from, blocks[i].size));
    }
    return OFP_DONE;
}

/* ---- 6. Reading the text (section 3) --------------------------------------------------------- */

struct parser {
    const uint8_t *at, *end; /* the rest of the current line, without its line break */
    struct settings_file *file;
    enum table table;           /* where the current line stands */
    bool seen_version;
    bool seen_table[TABLE_COUNT];
    bool seen_key[KEY_COUNT]; /* in this table */
    uint32_t unknown_at;      /* the current [[unknown]]; its two keys can come in any order */
    uint8_t unknown_bytes[LIST_MAX];
    size_t unknown_size;
};

struct value {
    uint32_t number;     /* NUMBER and TRUTH */
    const uint8_t *text; /* TEXT, inside the file */
    size_t size;         /* of the text or of the list */
    uint8_t list[LIST_MAX]; /* LIST; no key allows a number above 255 in a list */
};

static void skip_blanks(struct parser *p)
{
    while (p->at < p->end && (*p->at == ' ' || *p->at == '\t'))
        p->at++;
}

/* Goes past `word` if the line continues with it. */
static bool take(struct parser *p, const char *word)
{
    const uint8_t *at = p->at;
    for (; *word != '\0'; word++, at++)
        if (at == p->end || *at != (uint8_t)*word)
            return false;
    p->at = at;
    return true;
}

static bool equals(const uint8_t *text, size_t size, const char *word)
{
    size_t i = 0;
    while (i < size && word[i] != '\0' && text[i] == (uint8_t)word[i])
        i++;
    return i == size && word[i] == '\0';
}

/*
 * The length of the UTF-8 character at `at`, or 0 if there is none that a comment may hold.
 * Section 3 calls the file UTF-8 and a subset of TOML 1.0. TOML allows no control character in a
 * comment except the tab, so "any text" can't mean a zero byte or a lone CR.
 */
static size_t text_character(const uint8_t *at, const uint8_t *end)
{
    uint32_t c = *at, least;
    size_t size;

    if (c < 0x80)
        return c == '\t' || (c >= 0x20 && c != 0x7F) ? 1 : 0;
    if ((c & 0xE0) == 0xC0) {
        size = 2, c &= 0x1F, least = 0x80;
    } else if ((c & 0xF0) == 0xE0) {
        size = 3, c &= 0x0F, least = 0x800;
    } else if ((c & 0xF8) == 0xF0) {
        size = 4, c &= 0x07, least = 0x10000;
    } else {
        return 0;
    }
    if ((size_t)(end - at) < size)
        return 0;
    for (size_t i = 1; i < size; i++) {
        if ((at[i] & 0xC0) != 0x80)
            return 0;
        c = c << 6 | (at[i] & 0x3Fu);
    }
    /* too long a spelling, half of a UTF-16 pair, or past the end of Unicode */
    if (c < least || (c >= 0xD800 && c <= 0xDFFF) || c > 0x10FFFF)
        return 0;
    return size;
}

/* After an item only blanks and a comment may follow. */
static enum ofp_result end_of_line(struct parser *p)
{
    skip_blanks(p);
    if (p->at == p->end)
        return OFP_DONE;
    if (*p->at != '#')
        return OFP_FILE_FORM;
    while (p->at < p->end) {
        size_t size = text_character(p->at, p->end);
        if (size == 0)
            return OFP_FILE_COMMENT;
        p->at += size;
    }
    return OFP_DONE;
}

/* The value of a digit, or 16 if it is none. */
static uint32_t digit(uint8_t c)
{
    if (c >= '0' && c <= '9')
        return (uint32_t)(c - '0');
    if (c >= 'a' && c <= 'f')
        return (uint32_t)(c - 'a') + 10;
    if (c >= 'A' && c <= 'F')
        return (uint32_t)(c - 'A') + 10;
    return 16;
}

/*
 * A whole number, checked against the range of its key. "No leading zeros" is about decimal
 * numbers: 0x020 is fine, as in TOML.
 */
static enum ofp_result read_number(struct parser *p, const struct key_rule *rule, uint32_t *number)
{
    uint32_t base = take(p, "0x") ? 16 : 10;
    const uint8_t *first = p->at;
    uint32_t n = 0;

    for (; p->at < p->end && digit(*p->at) < base; p->at++) {
        uint32_t d = digit(*p->at);
        if (n > (UINT32_MAX - d) / base)
            return OFP_FILE_RANGE;
        n = n * base + d;
    }
    if (p->at == first || (base == 10 && *first == '0' && p->at - first > 1))
        return OFP_FILE_VALUE;
    if (n < rule->min || n > rule->max || (n - rule->min) % rule->step != 0)
        return OFP_FILE_RANGE;
    *number = n;
    return OFP_DONE;
}

static enum ofp_result read_text(struct parser *p, struct value *value)
{
    if (!take(p, "\""))
        return OFP_FILE_VALUE;
    value->text = p->at;
    while (p->at < p->end && *p->at >= 0x20 && *p->at <= 0x7E && *p->at != '"' && *p->at != '\\')
        p->at++;
    value->size = (size_t)(p->at - value->text);
    return take(p, "\"") ? OFP_DONE : OFP_FILE_VALUE;
}

static enum ofp_result read_list(struct parser *p, const struct key_rule *rule, struct value *value)
{
    if (!take(p, "["))
        return OFP_FILE_VALUE;
    do {
        uint32_t number = 0;
        skip_blanks(p);
        enum ofp_result result = read_number(p, rule, &number);
        if (result != OFP_DONE)
            return result;
        if (value->size == LIST_MAX)
            return OFP_FILE_RANGE;
        value->list[value->size++] = (uint8_t)number;
        skip_blanks(p);
    } while (take(p, ","));
    return take(p, "]") ? OFP_DONE : OFP_FILE_VALUE;
}

static enum ofp_result read_value(struct parser *p, const struct key_rule *rule,
                                  struct value *value)
{
    clear(value, sizeof *value);
    switch (rule->kind) {
    case NUMBER:
        return read_number(p, rule, &value->number);
    case TRUTH:
        value->number = take(p, "true");
        return value->number || take(p, "false") ? OFP_DONE : OFP_FILE_VALUE;
    case TEXT:
        return read_text(p, value);
    default:
        return read_list(p, rule, value);
    }
}

/* Puts a value into the settings, and checks what a range in key_rules can't say. */
static enum ofp_result store(struct parser *p, enum key key, const struct value *value)
{
    struct settings_file *file = p->file;
    const uint8_t *text = value->text;
    size_t size = value->size;

    if (key < NAME) {
        struct profile *profile = &file->profile[file->profiles - 1];
        struct settings *to = p->table == PROFILE       ? &profile->shared
                              : p->table == PROFILE_XMP ? &profile->only[FORMAT_XMP]
                                                        : &profile->only[FORMAT_EXPO];
        to->has[key] = true;
        to->value[key] = (uint16_t)value->number; /* no range goes past 65535 */
        for (size_t i = 0; key == CL_LIST && i < size; i++)
            set_cl_bit(to->cl_bits, value->list[i]);
        return OFP_DONE;
    }

    switch (key) {
    case NAME: {
        struct profile *profile = &file->profile[file->profiles - 1];
        if (size > NAME_SIZE)
            return OFP_FILE_RANGE;
        for (size_t i = 0; i < size; i++)
            profile->name[i] = text[i];
        profile->name_size = (uint8_t)size;
        return OFP_DONE;
    }
    case VERSION:
        return equals(text, size, "0.1") ? OFP_DONE : OFP_FILE_VERSION;
    case FORMATS: {
        bool both = equals(text, size, "xmp+expo");
        file->wants[FORMAT_XMP] = both || equals(text, size, "xmp");
        file->wants[FORMAT_EXPO] = both || equals(text, size, "expo");
        return file->wants[FORMAT_XMP] || file->wants[FORMAT_EXPO] ? OFP_DONE : OFP_FILE_RANGE;
    }
    case PMIC:
        if (size != 2)
            return OFP_FILE_RANGE;
        file->has_pmic = true;
        file->pmic[0] = value->list[0];
        file->pmic[1] = value->list[1];
        return OFP_DONE;
    case PAD:
        file->pad = (uint8_t)value->number;
        return OFP_DONE;
    case REVISION:
        if (size != 3 || digit(text[0]) > 9 || text[1] != '.' || digit(text[2]) > 9)
            return OFP_FILE_RANGE;
        file->revision = (uint8_t)(digit(text[0]) * 16 + digit(text[2]));
        return OFP_DONE;
    case AT:
        p->unknown_at = value->number;
        return OFP_DONE;
    case BYTES:
        for (size_t i = 0; i < size; i++)
            p->unknown_bytes[i] = value->list[i];
        p->unknown_size = size;
        return OFP_DONE;
    case KIND:
        return equals(text, size, "label") || equals(text, size, "report")
                       || equals(text, size, "card") || equals(text, size, "measured")
                   ? OFP_DONE
                   : OFP_FILE_RANGE;
    default: /* free text in [evidence] never changes a byte (section 3.6) */
        return OFP_DONE;
    }
}

static enum ofp_result read_key(struct parser *p)
{
    const uint8_t *name = p->at;
    enum key key = 0;
    struct value value;
    enum ofp_result result;

    while (p->at < p->end && ((*p->at >= 'a' && *p->at <= 'z') || *p->at == '_' || digit(*p->at) < 10))
        p->at++;
    while (key < KEY_COUNT && !((key_rules[key].tables & IN(p->table)) != 0
                                && equals(name, (size_t)(p->at - name), key_rules[key].name)))
        key++;
    /* Section 3.1: nothing but comments and empty lines may stand before the version. */
    if (!p->seen_version && key != VERSION)
        return OFP_FILE_VERSION;
    if (key == KEY_COUNT)
        return OFP_FILE_KEY;
    if (p->seen_key[key])
        return OFP_FILE_KEY_TWICE;
    p->seen_key[key] = true;
    p->seen_version = true;

    skip_blanks(p);
    if (!take(p, "="))
        return OFP_FILE_FORM;
    skip_blanks(p);
    result = read_value(p, &key_rules[key], &value);
    if (result == OFP_DONE)
        result = store(p, key, &value);
    return result == OFP_DONE ? end_of_line(p) : result;
}

/* At the end of a table: is it complete? A finished [[unknown]] goes into the layer. */
static enum ofp_result close_table(struct parser *p)
{
    if (p->table == EVIDENCE && !p->seen_key[KIND])
        return OFP_FILE_KEY_MISSING;
    if (p->table != UNKNOWN)
        return OFP_DONE;
    if (!p->seen_key[AT] || !p->seen_key[BYTES])
        return OFP_FILE_KEY_MISSING;
    for (size_t i = 0; i < p->unknown_size; i++) {
        uint32_t position = p->unknown_at + (uint32_t)i;
        if (position >= AREA_END || is_checksum(position) || is_voltage(position))
            return OFP_FILE_UNKNOWN;
        p->file->has_unknown[IN_AREA(position)] = true;
        p->file->unknown[IN_AREA(position)] = p->unknown_bytes[i];
    }
    return OFP_DONE;
}

static enum ofp_result read_header(struct parser *p)
{
    enum table table = PROFILE;
    enum ofp_result result;

    if (!p->seen_version)
        return OFP_FILE_VERSION;
    while (table < TABLE_COUNT && !take(p, headers[table]))
        table++;
    if (table == TABLE_COUNT)
        return OFP_FILE_TABLE;
    result = close_table(p);
    if (result != OFP_DONE)
        return result;

    if (table == PROFILE) {
        if (p->file->profiles == 2)
            return OFP_FILE_PROFILES;
        p->file->profiles++;
        p->seen_table[PROFILE_XMP] = false; /* these two may come again */
        p->seen_table[PROFILE_EXPO] = false;
    } else if ((table == PROFILE_XMP || table == PROFILE_EXPO) && p->file->profiles == 0) {
        return OFP_FILE_TABLE_ALONE;
    } else if (table != UNKNOWN && p->seen_table[table]) {
        return OFP_FILE_TABLE_TWICE;
    }
    p->seen_table[table] = true;
    p->table = table;
    clear(p->seen_key, sizeof p->seen_key);
    return end_of_line(p);
}

static enum ofp_result parse(const uint8_t *text, size_t size, struct settings_file *file,
                             size_t *line)
{
    struct parser p;
    size_t next = 0;
    enum ofp_result result = OFP_DONE;

    clear(&p, sizeof p);
    p.file = file;
    p.table = TOP;
    start_file(file);
    for (*line = 1; next < size; (*line)++) {
        p.at = p.end = text + next;
        while (next < size && text[next] != '\n')
            next++;
        p.end = text + next;
        if (next < size) {
            next++;
            if (p.end > p.at && p.end[-1] == '\r') /* CR LF; a CR alone ends no line */
                p.end--;
        }
        skip_blanks(&p);
        if (p.at == p.end || *p.at == '#')
            result = end_of_line(&p);
        else if (*p.at == '[')
            result = read_header(&p);
        else
            result = read_key(&p);
        if (result != OFP_DONE)
            return result;
    }
    *line = 0;
    if (!p.seen_version)
        return OFP_FILE_VERSION;
    if (file->profiles == 0)
        return OFP_FILE_PROFILES;
    return close_table(&p);
}

/* ---- 7. Describing a card (section 5) -------------------------------------------------------- */

static uint32_t distance(uint32_t a, uint32_t b)
{
    return a > b ? a - b : b - a;
}

/* The speed, a multiple of 100, whose rule gives `tck_ps` or comes closest to it. */
static uint32_t nearest_speed(uint32_t tck_ps)
{
    uint32_t best = key_rules[SPEED].min;
    for (uint32_t speed = best; speed <= key_rules[SPEED].max; speed += 100)
        if (distance(2000000u / speed, tck_ps) < distance(2000000u / best, tck_ps))
            best = speed;
    return best;
}

/* The allowed number of ticks that comes closest to `ps`. If two are equally close, the lower one. */
static uint32_t nearest_ticks(enum key key, uint32_t tck_ps, uint32_t ps)
{
    const struct key_rule *rule = &key_rules[key];
    uint32_t best = rule->min;
    for (uint32_t ticks = best; ticks <= rule->max; ticks += rule->step)
        if (distance(ticks * tck_ps, ps) < distance(best * tck_ps, ps))
            best = ticks;
    return best;
}

/* Takes one profile apart, the opposite of build_xmp_profile() and build_expo_profile(). */
static enum ofp_result take_apart(const uint8_t *from, enum format format, struct values *values)
{
    bool xmp = format == FORMAT_XMP;
    uint32_t *v = values->v;
    const uint8_t *nine = from + (xmp ? 13 : 6);
    const uint8_t *finer = from + (xmp ? 31 : 24);

    clear(values, sizeof *values);
    v[VDD] = byte_to_voltage(from[xmp ? 1 : 0], VDD);
    v[VDDQ] = byte_to_voltage(from[xmp ? 2 : 1], VDDQ);
    v[VPP] = byte_to_voltage(from[xmp ? 0 : 2], VPP);
    v[VMC] = xmp ? byte_to_voltage(from[4], VMC) : 1100;
    if (v[VDD] == 0 || v[VDDQ] == 0 || v[VPP] == 0 || v[VMC] == 0)
        return OFP_CARD_VOLTAGE;

    v[TCK_PS] = get16(from + (xmp ? 5 : 4));
    for (unsigned i = 0; i < NINE_COUNT; i++)
        v[NINE + i] = get16(nine + 2 * i);
    for (unsigned i = 0; i < FINER_COUNT; i++)
        v[xmp ? xmp_finer[i].key : FINER + i] = get16(finer + (xmp ? 3 : 2) * i);
    for (unsigned i = 0; i < FINER_COUNT * (xmp ? 3u : 2u); i++)
        if (finer[i] != 0) /* section 5: true if any of its finer bytes isn't 0 */
            v[FINE] = 1;

    v[SPEED] = nearest_speed(v[TCK_PS]);
    v[CL] = nearest_ticks(CL, v[TCK_PS], v[TAA_PS]);
    v[TRCD] = nearest_ticks(TRCD, v[TCK_PS], v[TRCD_PS]);
    v[TRP] = nearest_ticks(TRP, v[TCK_PS], v[TRP_PS]);
    v[TRAS] = nearest_ticks(TRAS, v[TCK_PS], v[TRAS_PS]);

    for (size_t i = 0; xmp && i < 5; i++)
        values->cl_bits[i] = from[7 + i];
    v[BOOST] = xmp ? from[59] : 0;
    /* A rate above 3 has no key. Then the rule's 2 stands here and [[unknown]] has the real one. */
    v[COMMAND_RATE] = xmp && from[60] <= key_rules[COMMAND_RATE].max ? from[60] : 2;
    return OFP_DONE;
}

/* Keeps only what the rules don't give already (section 5: "should leave out"). */
static void keep_needed(const struct values *card_has, enum format format, const uint8_t *card,
                        struct settings *to)
{
    struct values now; /* what the writer will have worked out when it comes to this key */
    uint8_t only_cl[5] = { 0 };
    bool any_cl = false, other_cl = false;

    clear(&now, sizeof now);
    for (enum key key = 0; key < SETTING_COUNT; key++) {
        uint32_t want = card_has->v[key];
        uint32_t rule = key <= LAST_REQUIRED ? 0 : by_rule(key, now.v, format, card);
        if (key == CL_LIST || (is_finer(key) && now.v[FINE] == 0))
            continue;
        /*
         * An exact timing of 0 has no key, because keys begin at 1. We write 1, and [[unknown]]
         * sets the byte to 0. Leaving the key out isn't safe: the rule could give more than 65535,
         * and our own file would be refused.
         */
        if (want != rule && want < key_rules[key].min)
            want = key_rules[key].min;
        now.v[key] = want;
        to->has[key] = want != rule;
        to->value[key] = (uint16_t)want;
    }

    if (format == FORMAT_EXPO)
        return;
    set_cl_bit(only_cl, now.v[CL]);
    for (size_t i = 0; i < 5; i++) {
        to->cl_bits[i] = card_has->cl_bits[i];
        any_cl = any_cl || to->cl_bits[i] != 0;
        other_cl = other_cl || to->cl_bits[i] != only_cl[i];
    }
    /* A list can't be empty. If no bit is set, [[unknown]] clears the bit of "cl". */
    to->has[CL_LIST] = any_cl && other_cl;
}

/*
 * Moves to [[profile]] what both formats agree on, so that the file is short. What differs, or what
 * only one format needs, must stay in the table of that format: an exact value in [[profile]] would
 * also win over the ticks of the other format (section 3.3). Keys for XMP only can always move.
 */
static void share(struct profile *profile, bool in_xmp, bool in_expo)
{
    struct settings *xmp = &profile->only[FORMAT_XMP], *expo = &profile->only[FORMAT_EXPO];
    for (enum key key = 0; key < SKIP; key++) {
        struct settings *from = xmp->has[key] ? xmp : expo;
        bool same = xmp->has[key] && expo->has[key] && xmp->value[key] == expo->value[key];
        bool xmp_only = (key_rules[key].tables & IN(PROFILE_EXPO)) == 0;
        if (!from->has[key] || !(same || xmp_only || !in_xmp || !in_expo))
            continue;
        profile->shared.has[key] = true;
        profile->shared.value[key] = from->value[key];
        for (size_t i = 0; key == CL_LIST && i < 5; i++)
            profile->shared.cl_bits[i] = from->cl_bits[i];
        xmp->has[key] = expo->has[key] = false;
    }
}

static bool is_name_character(uint8_t c)
{
    return c >= 0x20 && c <= 0x7E && c != '"' && c != '\\';
}

/*
 * Reads the names as if they were filled up with `pad`, and returns how many bytes that explains
 * wrongly. A character that a name can't hold becomes "?", and [[unknown]] puts it right.
 */
static unsigned take_names(const uint8_t *names, uint8_t pad, struct settings_file *file)
{
    unsigned wrong = 0;
    for (unsigned n = 0; n < 3; n++, names += NAME_SIZE) {
        size_t size = 0;
        if (n < 2 && is_written(file, n, FORMAT_XMP)) {
            for (size = NAME_SIZE; size > 0 && names[size - 1] == pad;)
                size--;
            file->profile[n].name_size = (uint8_t)size;
        }
        for (size_t i = 0; i < NAME_SIZE; i++) {
            if (i < size)
                file->profile[n].name[i] = is_name_character(names[i]) ? names[i] : '?';
            if (i < size ? !is_name_character(names[i]) : names[i] != pad)
                wrong++;
        }
    }
    return wrong;
}

static bool has_letters(const uint8_t *card, enum format format)
{
    const uint8_t *xmp = card + XMP_HEADER, *expo = card + EXPO_BLOCK;
    if (format == FORMAT_XMP)
        return xmp[0] == 0x0C && xmp[1] == 0x4A && xmp[2] == 0x30;
    return expo[0] == 'E' && expo[1] == 'X' && expo[2] == 'P' && expo[3] == 'O';
}

/* Everything of section 5 except the text itself. */
static enum ofp_result describe(const uint8_t *card, struct settings_file *file)
{
    bool there[2][FORMAT_COUNT];
    uint8_t area[AREA_SIZE];
    enum ofp_result result;

    start_file(file);
    for (enum format format = 0; format < FORMAT_COUNT; format++) {
        for (unsigned n = 0; n < 2; n++) {
            const uint8_t *tck = card + (format == FORMAT_XMP ? XMP_PROFILE(n) + 5 : EXPO_PROFILE(n) + 4);
            there[n][format] = has_letters(card, format) && get16(tck) != 0;
            if (there[n][format] && file->profiles < n + 1)
                file->profiles = n + 1;
        }
        file->wants[format] = there[0][format] || there[1][format];
    }
    if (file->profiles == 0)
        return OFP_CARD_NO_PROFILE;

    for (unsigned n = 0; n < file->profiles; n++) {
        struct profile *profile = &file->profile[n];
        for (enum format format = 0; format < FORMAT_COUNT; format++) {
            const uint8_t *from = card + (format == FORMAT_XMP ? XMP_PROFILE(n) : EXPO_PROFILE(n));
            struct values values;
            if (there[n][format]) {
                result = take_apart(from, format, &values);
                if (result != OFP_DONE)
                    return result;
                keep_needed(&values, format, card, &profile->only[format]);
            } else if (file->wants[format]) {
                profile->only[format].has[SKIP] = true;
                profile->only[format].value[SKIP] = 1;
            }
        }
        share(profile, there[n][FORMAT_XMP], there[n][FORMAT_EXPO]);
    }

    if (file->wants[FORMAT_XMP]) {
        const uint8_t *header = card + XMP_HEADER;
        file->pmic[0] = header[5];
        file->pmic[1] = header[6];
        file->has_pmic = header[5] != card[198] || header[6] != card[199];
        file->pad = take_names(header + 14, 0, file) < take_names(header + 14, 32, file) ? 0 : 32;
        take_names(header + 14, file->pad, file);
    }
    if (file->wants[FORMAT_EXPO]) {
        uint8_t revision = card[EXPO_BLOCK + 4];
        if (revision >> 4 <= 9 && (revision & 15) <= 9)
            file->revision = revision;
    }

    /* Write it as a test. What differs is what no key describes. */
    result = build(file, card, area);
    if (result != OFP_DONE)
        return OFP_NOT_CONFIRMED;
    for (uint32_t position = AREA; position < AREA_END; position++) {
        size_t i = IN_AREA(position);
        if (area[i] == card[position] || is_checksum(position))
            continue;
        if (is_voltage(position)) /* for example in a profile that isn't there */
            return OFP_CARD_VOLTAGE;
        file->has_unknown[i] = true;
        file->unknown[i] = card[position];
    }
    return OFP_DONE;
}

/* ---- 8. Printing the text (section 3) -------------------------------------------------------- */

struct printer {
    uint8_t *to;
    size_t size, max;
    bool full;
};

static void print_bytes(struct printer *out, const uint8_t *bytes, size_t size)
{
    for (size_t i = 0; i < size; i++) {
        if (out->size == out->max) {
            out->full = true;
            return;
        }
        out->to[out->size++] = bytes[i];
    }
}

static void print(struct printer *out, const char *text)
{
    for (; *text != '\0'; text++) {
        uint8_t c = (uint8_t)*text;
        print_bytes(out, &c, 1);
    }
}

static void print_number(struct printer *out, uint32_t number)
{
    uint8_t digits[10]; /* 4294967295 has ten */
    size_t first = sizeof digits;
    do {
        digits[--first] = (uint8_t)('0' + number % 10);
        number /= 10;
    } while (number != 0);
    print_bytes(out, digits + first, sizeof digits - first);
}

static void print_hex(struct printer *out, uint8_t byte)
{
    static const char digits[] = "0123456789ABCDEF";
    uint8_t text[4] = { '0', 'x', (uint8_t)digits[byte >> 4], (uint8_t)digits[byte & 15] };
    print_bytes(out, text, 4);
}

static void print_key(struct printer *out, enum key key)
{
    print(out, key_rules[key].name);
    print(out, " = ");
}

/* One table of a profile. An empty [profile.xmp] or [profile.expo] is left out. */
static void print_settings(struct printer *out, const struct settings *settings, enum table table)
{
    bool open = table == PROFILE; /* its header is printed already, because of the name */
    for (enum key key = 0; key < SETTING_COUNT; key++) {
        if (!settings->has[key])
            continue;
        if (!open) {
            print(out, "\n");
            print(out, headers[table]);
            print(out, "\n");
            open = true;
        }
        print_key(out, key);
        if (key == CL_LIST) {
            const char *before = "[";
            for (uint32_t bit = 0; bit < 40; bit++) {
                if ((settings->cl_bits[bit / 8] >> bit % 8 & 1) == 0)
                    continue;
                print(out, before);
                print_number(out, 20 + 2 * bit);
                before = ", ";
            }
            print(out, "]");
        } else if (key_rules[key].kind == TRUTH) {
            print(out, settings->value[key] ? "true" : "false");
        } else {
            print_number(out, settings->value[key]);
        }
        print(out, "\n");
    }
}

static void print_unknown(struct printer *out, const struct settings_file *file)
{
    for (size_t i = 0; i < AREA_SIZE;) {
        if (!file->has_unknown[i]) {
            i++;
            continue;
        }
        print(out, "\n[[unknown]]\n");
        print_key(out, AT);
        print_number(out, AREA + (uint32_t)i);
        print(out, "\n");
        print_key(out, BYTES);
        for (size_t n = 0; n < LIST_MAX && i < AREA_SIZE && file->has_unknown[i]; n++, i++) {
            print(out, n == 0 ? "[" : ", ");
            print_hex(out, file->unknown[i]);
        }
        print(out, "]\n");
    }
}

static void print_file(struct printer *out, const struct settings_file *file)
{
    print(out, "ofp = \"0.1\"\n");
    if (!file->wants[FORMAT_EXPO])
        print(out, "formats = \"xmp\"\n");
    if (!file->wants[FORMAT_XMP])
        print(out, "formats = \"expo\"\n");

    for (unsigned n = 0; n < file->profiles; n++) {
        const struct profile *profile = &file->profile[n];
        print(out, "\n[[profile]]\n");
        if (profile->name_size > 0) {
            print_key(out, NAME);
            print(out, "\"");
            print_bytes(out, profile->name, profile->name_size);
            print(out, "\"\n");
        }
        print_settings(out, &profile->shared, PROFILE);
        print_settings(out, &profile->only[FORMAT_XMP], PROFILE_XMP);
        print_settings(out, &profile->only[FORMAT_EXPO], PROFILE_EXPO);
    }

    if (file->has_pmic || file->pad != 32)
        print(out, "\n[xmp]\n");
    if (file->has_pmic) {
        print_key(out, PMIC);
        print(out, "[");
        print_hex(out, file->pmic[0]);
        print(out, ", ");
        print_hex(out, file->pmic[1]);
        print(out, "]\n");
    }
    if (file->pad != 32)
        print(out, "pad = 0\n");
    if (file->revision != 0x10) {
        uint8_t text[3] = { (uint8_t)('0' + (file->revision >> 4)), '.',
                            (uint8_t)('0' + (file->revision & 15)) };
        print(out, "\n[expo]\nrevision = \"");
        print_bytes(out, text, 3);
        print(out, "\"\n");
    }
    print_unknown(out, file);
}

/* ---- 9. The public functions ----------------------------------------------------------------- */

/* From the text to the 320 bytes. `card` has passed check_card(). */
static enum ofp_result text_to_area(const uint8_t *text, size_t size, const uint8_t *card,
                                    uint8_t area[AREA_SIZE], size_t *line)
{
    struct settings_file file;
    enum ofp_result result = parse(text, size, &file, line);
    return result == OFP_DONE ? build(&file, card, area) : result;
}

enum ofp_result ofp_write(const uint8_t *file, size_t file_size, uint8_t *card, size_t card_size,
                          size_t *line)
{
    uint8_t area[AREA_SIZE];
    size_t stopped_at = 0;
    enum ofp_result result = check_card(card, card_size);

    if (result == OFP_DONE)
        result = text_to_area(file, file_size, card, area, &stopped_at);
    if (line != NULL)
        *line = stopped_at;
    /* Section 4: a refusal changes nothing at all. So the card changes here, in one go. */
    for (size_t i = 0; result == OFP_DONE && i < AREA_SIZE; i++)
        card[AREA + i] = area[i];
    return result;
}

static enum ofp_result card_to_text(const uint8_t *card, struct printer *out)
{
    struct settings_file file;
    enum ofp_result result = describe(card, &file);
    if (result == OFP_DONE)
        print_file(out, &file);
    return result == OFP_DONE && out->full ? OFP_NO_ROOM : result;
}

/*
 * Section 5 has one hard rule: writing the file back must give the same 320 bytes. We don't trust
 * our own code with that. The finished text is read and built again, and compared.
 */
static enum ofp_result confirm(const uint8_t *card, const uint8_t *text, size_t size)
{
    uint8_t area[AREA_SIZE];
    size_t line = 0;
    if (text_to_area(text, size, card, area, &line) != OFP_DONE)
        return OFP_NOT_CONFIRMED;
    for (size_t i = 0; i < AREA_SIZE; i++)
        if (area[i] != card[AREA + i])
            return OFP_NOT_CONFIRMED;
    return OFP_DONE;
}

enum ofp_result ofp_read(const uint8_t *card, size_t card_size, uint8_t *file, size_t file_max,
                         size_t *file_size)
{
    struct printer out = { file, 0, file_max, false };
    enum ofp_result result = check_card(card, card_size);

    *file_size = 0;
    if (result != OFP_DONE)
        return result;
    /* Section 5: all four checksums must be right, also in a block that isn't used. */
    for (size_t i = 0; i < 4; i++) {
        const uint8_t *from = card + blocks[i].from;
        if (checksum(from, blocks[i].size) != get16(from + blocks[i].size))
            return OFP_CARD_PROFILE_CHECKSUM;
    }
    result = card_to_text(card, &out);
    if (result == OFP_DONE)
        result = confirm(card, file, out.size);
    if (result == OFP_DONE)
        *file_size = out.size;
    return result;
}

const char *ofp_explain(enum ofp_result result)
{
    switch (result) {
    case OFP_DONE: return "done";
    case OFP_CARD_SIZE_WRONG: return "the card isn't 1,024 bytes long";
    case OFP_CARD_NOT_DDR5: return "the card isn't a DDR5 card: byte 2 isn't 0x12";
    case OFP_CARD_BASE_CHECKSUM: return "the base checksum of the card is wrong";
    case OFP_CARD_PROFILE_CHECKSUM: return "a checksum in the profile area of the card is wrong";
    case OFP_CARD_NO_PROFILE: return "the card has no XMP 3.0 or EXPO profile";
    case OFP_CARD_VOLTAGE: return "the card has a voltage that OFP can't describe";
    case OFP_FILE_VERSION: return "the file must begin with ofp = \"0.1\"";
    case OFP_FILE_FORM: return "this line has a form that OFP doesn't allow";
    case OFP_FILE_COMMENT: return "a comment holds a control character or isn't UTF-8";
    case OFP_FILE_TABLE: return "OFP has no such table";
    case OFP_FILE_TABLE_TWICE: return "this table may appear only once";
    case OFP_FILE_TABLE_ALONE: return "this table needs a [[profile]] above it";
    case OFP_FILE_PROFILES: return "a file needs one or two [[profile]]";
    case OFP_FILE_KEY: return "this table has no such key";
    case OFP_FILE_KEY_TWICE: return "the same key stands twice in one table";
    case OFP_FILE_KEY_MISSING: return "a required key is missing";
    case OFP_FILE_VALUE: return "the value has the wrong kind or form";
    case OFP_FILE_RANGE: return "the value isn't allowed for this key";
    case OFP_FILE_TIMING: return "a timing works out to more than 65535";
    case OFP_FILE_SKIPPED: return "a format is left without a profile";
    case OFP_FILE_UNKNOWN: return "[[unknown]] touches a checksum, a voltage or the end of its area";
    case OFP_NO_ROOM: return "there is not enough room for the file";
    case OFP_NOT_CONFIRMED: return "internal check failed: the text doesn't give the same card";
    }
    return "unknown result";
}
