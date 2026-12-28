/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Open Fast Profile (OFP) 0.1 in C99. "Section" always means a section of SPEC.md.
 *
 * How it works:
 *
 *   ofp_write:  file --parse--> struct settings_file --build--> 320 bytes --> card
 *   ofp_read:   card --describe--> struct settings_file --print--> file
 *
 * The reader first notes a value for every key, then asks the writer: it leaves a key out if build()
 * still gives the bytes of the card without it. What build() can't reproduce at all is a byte that no
 * key describes, so it goes into [[unknown]]. This way the reader can't forget a byte. If section 3.5
 * forbids that [[unknown]], the card is refused.
 *
 * Short of time? Read the two tables in 1 and 2, then resolve() in 5, build() in 6 and describe()
 * in 8. The rest is a strict text reader (7) and a printer (9).
 *
 * Contents: 1 the keys, 2 where the values are stored, 3 the settings, 4 bytes and checksums,
 * 5 the rules for missing keys, 6 building the bytes, 7 reading the text, 8 describing a card,
 * 9 printing the text, 10 the public functions.
 */
#include "ofp.h"

#include <stdbool.h>

/* The profile area, section 2. Positions in this file are positions on the card, as in SPEC.md. */
#define AREA 640u
#define AREA_SIZE 320u
#define AREA_END (AREA + AREA_SIZE)
#define IN_AREA(position) ((position) - AREA)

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
 * The settings of a profile come first. A rule for a missing key only uses keys that stand before it
 * here, so one pass in this order works them all out.
 */
enum key {
    SPEED, CL, TRCD, TRP, TRAS, VDD, /* the required ones */
    VDDQ, VPP, VMC, TCK_PS,
    TAA_PS, TRCD_PS, TRP_PS, TRAS_PS, TRC_PS, TWR_PS, TRFC1_NS, TRFC2_NS, TRFCSB_NS,
    FINE,
    TRRD_L_PS, TCCD_L_PS, TCCD_L_WR_PS, TCCD_L_WR2_PS, TFAW_PS, TCCD_L_WTR_PS, TCCD_S_WTR_PS,
    TRTP_PS, /* the eight finer timings */
    CL_LIST, COMMAND_RATE, BOOST, SKIP,
    SETTING_COUNT,
    /* the keys that aren't settings of a profile */
    NAME = SETTING_COUNT, VERSION, FORMATS, PMIC, PAD, REVISION, AT, BYTES, KIND, BY, DATE, SOURCE,
    NOTE,
    KEY_COUNT
};

static bool is_required(enum key key) { return key <= VDD; }
static bool is_finer(enum key key) { return key >= TRRD_L_PS && key <= TRTP_PS; }

enum kind { NUMBER, TRUTH, TEXT, LIST };

/* Where a key may stand: one bit for each table. (Not called IN, because edk2 has a macro IN.) */
#define ONLY_IN(table) (1u << (table))
#define BOTH (ONLY_IN(PROFILE) | ONLY_IN(PROFILE_XMP) | ONLY_IN(PROFILE_EXPO))
#define XMP_ONLY (ONLY_IN(PROFILE) | ONLY_IN(PROFILE_XMP))

struct key_rule {
    const char *name;
    uint8_t tables;
    uint8_t kind;
    uint16_t min, max, step; /* for a number, and for each number of a list */
    uint8_t card_at;         /* "from the card, byte ...", or 0 */
};

#define TICKS(name) { name, BOTH, NUMBER, 1, 999, 1, 0 }
#define TIMING(name, card_at) { name, BOTH, NUMBER, 1, 65535, 1, card_at }
#define MILLIVOLT(name, tables, min, max) { name, tables, NUMBER, min, max, 50, 0 }
#define FREE_TEXT(name, table) { name, ONLY_IN(table), TEXT, 0, 0, 1, 0 }

static const struct key_rule key_rules[KEY_COUNT] = {
    [SPEED] = { "speed", BOTH, NUMBER, 3200, 12800, 1, 0 },
    [CL] = { "cl", BOTH, NUMBER, 20, 98, 2, 0 },
    [TRCD] = TICKS("trcd"),
    [TRP] = TICKS("trp"),
    [TRAS] = TICKS("tras"),
    [VDD] = MILLIVOLT("vdd_mv", BOTH, 1000, 1500),
    [VDDQ] = MILLIVOLT("vddq_mv", BOTH, 1000, 1500),
    [VPP] = MILLIVOLT("vpp_mv", BOTH, 1500, 2100),
    [VMC] = MILLIVOLT("vmc_mv", XMP_ONLY, 1000, 1500),
    [TCK_PS] = TIMING("tck_ps", 0),
    [TAA_PS] = TIMING("taa_ps", 0),
    [TRCD_PS] = TIMING("trcd_ps", 0),
    [TRP_PS] = TIMING("trp_ps", 0),
    [TRAS_PS] = TIMING("tras_ps", 0),
    [TRC_PS] = TIMING("trc_ps", 0),
    [TWR_PS] = TIMING("twr_ps", 40),
    [TRFC1_NS] = TIMING("trfc1_ns", 42),
    [TRFC2_NS] = TIMING("trfc2_ns", 44),
    [TRFCSB_NS] = TIMING("trfcsb_ns", 46),
    [FINE] = { "fine", BOTH, TRUTH, 0, 1, 1, 0 },
    [TRRD_L_PS] = TIMING("trrd_l_ps", 70),
    [TCCD_L_PS] = TIMING("tccd_l_ps", 73),
    [TCCD_L_WR_PS] = TIMING("tccd_l_wr_ps", 76),
    [TCCD_L_WR2_PS] = TIMING("tccd_l_wr2_ps", 79),
    [TFAW_PS] = TIMING("tfaw_ps", 0),
    [TCCD_L_WTR_PS] = TIMING("tccd_l_wtr_ps", 85),
    [TCCD_S_WTR_PS] = TIMING("tccd_s_wtr_ps", 88),
    [TRTP_PS] = TIMING("trtp_ps", 91),
    [CL_LIST] = { "cl_list", XMP_ONLY, LIST, 20, 98, 2, 0 },
    [COMMAND_RATE] = { "command_rate", XMP_ONLY, NUMBER, 0, 3, 1, 0 },
    [BOOST] = { "boost", XMP_ONLY, NUMBER, 0, 255, 1, 0 },
    [SKIP] = { "skip", ONLY_IN(PROFILE_XMP) | ONLY_IN(PROFILE_EXPO), TRUTH, 0, 1, 1, 0 },
    [NAME] = FREE_TEXT("name", PROFILE),
    [VERSION] = FREE_TEXT("ofp", TOP),
    [FORMATS] = FREE_TEXT("formats", TOP),
    [PMIC] = { "pmic", ONLY_IN(XMP), LIST, 0, 255, 1, 0 },
    [PAD] = { "pad", ONLY_IN(XMP), NUMBER, 0, 32, 32, 0 },
    [REVISION] = FREE_TEXT("revision", EXPO),
    [AT] = { "at", ONLY_IN(UNKNOWN), NUMBER, 640, 959, 1, 0 },
    [BYTES] = { "bytes", ONLY_IN(UNKNOWN), LIST, 0, 255, 1, 0 },
    [KIND] = FREE_TEXT("kind", EVIDENCE),
    [BY] = FREE_TEXT("by", EVIDENCE),
    [DATE] = FREE_TEXT("date", EVIDENCE),
    [SOURCE] = FREE_TEXT("source", EVIDENCE),
    [NOTE] = FREE_TEXT("note", EVIDENCE)
};

/* ---- 2. Where the values are stored (the profile tables of sections 4.2 and 4.3) ------------- */

enum format { FORMAT_XMP, FORMAT_EXPO, FORMAT_COUNT };

/* U16 is a 16-bit number. COPY is a byte of the public half; it belongs to the finer timing before. */
enum form { VOLTAGE, U16, BYTE, CL_BITS, COPY };

struct field {
    uint8_t position; /* from the start of the profile */
    uint8_t form;
    uint8_t what; /* the key, or the card byte for COPY */
};

static const struct field xmp_fields[] = {
    { 0, VOLTAGE, VPP }, { 1, VOLTAGE, VDD }, { 2, VOLTAGE, VDDQ }, { 4, VOLTAGE, VMC },
    { 5, U16, TCK_PS }, { 7, CL_BITS, CL_LIST },
    { 13, U16, TAA_PS }, { 15, U16, TRCD_PS }, { 17, U16, TRP_PS }, { 19, U16, TRAS_PS },
    { 21, U16, TRC_PS }, { 23, U16, TWR_PS }, { 25, U16, TRFC1_NS }, { 27, U16, TRFC2_NS },
    { 29, U16, TRFCSB_NS },
    { 31, U16, TRRD_L_PS }, { 33, COPY, 72 }, { 34, U16, TCCD_L_WR_PS }, { 36, COPY, 78 },
    { 37, U16, TCCD_L_WR2_PS }, { 39, COPY, 81 }, { 40, U16, TCCD_L_WTR_PS }, { 42, COPY, 87 },
    { 43, U16, TCCD_S_WTR_PS }, { 45, COPY, 90 }, { 46, U16, TCCD_L_PS }, { 48, COPY, 75 },
    { 49, U16, TRTP_PS }, { 51, COPY, 93 }, { 52, U16, TFAW_PS }, { 54, COPY, 84 },
    { 59, BYTE, BOOST }, { 60, BYTE, COMMAND_RATE }
};

static const struct field expo_fields[] = {
    { 0, VOLTAGE, VDD }, { 1, VOLTAGE, VDDQ }, { 2, VOLTAGE, VPP },
    { 4, U16, TCK_PS },
    { 6, U16, TAA_PS }, { 8, U16, TRCD_PS }, { 10, U16, TRP_PS }, { 12, U16, TRAS_PS },
    { 14, U16, TRC_PS }, { 16, U16, TWR_PS }, { 18, U16, TRFC1_NS }, { 20, U16, TRFC2_NS },
    { 22, U16, TRFCSB_NS },
    { 24, U16, TRRD_L_PS }, { 26, U16, TCCD_L_PS }, { 28, U16, TCCD_L_WR_PS },
    { 30, U16, TCCD_L_WR2_PS }, { 32, U16, TFAW_PS }, { 34, U16, TCCD_L_WTR_PS },
    { 36, U16, TCCD_S_WTR_PS }, { 38, U16, TRTP_PS }
};

static const struct layout {
    const struct field *fields;
    size_t count;
    uint16_t header;     /* where the header begins on the card */
    uint16_t profile[2]; /* where profiles 1 and 2 begin on the card */
    uint8_t tck_at;      /* the position of tck_ps in a profile */
    uint8_t letters[4];  /* the header begins with them */
    uint8_t letter_count;
} layouts[FORMAT_COUNT] = {
    { xmp_fields, sizeof xmp_fields / sizeof xmp_fields[0], 640, { 704, 768 }, 5,
      { 0x0C, 0x4A, 0x30 }, 3 },
    { expo_fields, sizeof expo_fields / sizeof expo_fields[0], 832, { 842, 882 }, 4,
      { 'E', 'X', 'P', 'O' }, 4 }
};

/* ---- 3. The settings: what a file says, and nothing that the rules add ---------------------- */

struct settings {
    bool has[SETTING_COUNT];
    uint32_t value[SETTING_COUNT]; /* a truth value is 0 or 1; CL_LIST uses cl_bits instead */
    uint8_t cl_bits[5];            /* the 40 bits of section 4.2, positions 7-11 */
};

struct profile {
    size_t line; /* of its header, for the messages */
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

/* ---- 4. Bytes and checksums ------------------------------------------------------------------ */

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

/* The table of section 3.5. is_forbidden() in 6 adds its conditions. */
static const uint16_t checksums[] = { 702, 703, 766, 767, 830, 831, 958, 959 };
static const uint16_t always_forbidden[] = {
    704, 705, 706, 708, 768, 769, 770, 772, 842, 843, 844, 882, 883, 884, /* voltages */
    709, 710, 773, 774, 846, 847, 886, 887,                               /* clocks */
    640, 641, 642, 832, 833, 834, 835                                     /* letters of a format */
};
static const uint16_t user_voltages[] = { 896, 897, 898, 900 };

static bool is_one_of(uint32_t position, const uint16_t *list, size_t size)
{
    for (size_t i = 0; i < size / sizeof *list; i++)
        if (position == list[i])
            return true;
    return false;
}

static bool is_checksum(uint32_t position)
{
    return is_one_of(position, checksums, sizeof checksums);
}

static bool is_user_voltage(uint32_t position)
{
    return is_one_of(position, user_voltages, sizeof user_voltages);
}

/* Does the header at `from` begin with the letters of its format? */
static bool has_letters(const uint8_t *from, enum format format)
{
    for (size_t i = 0; i < layouts[format].letter_count; i++)
        if (from[i] != layouts[format].letters[i])
            return false;
    return true;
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

/* ---- 5. The rules for missing keys (section 3.2) --------------------------------------------- */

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
    if (key_rules[key].card_at != 0)
        return get16(card + key_rules[key].card_at);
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
    case FINE: return format == FORMAT_EXPO;
    case TFAW_PS: return card[84] * 2000000u / v[SPEED]; /* one byte; divides once */
    case COMMAND_RATE: return 2;
    default: return 0; /* BOOST and SKIP; CL_LIST has no number */
    }
}

/*
 * Section 3.3: the table of the format first, then [[profile]], then the rule, for each key alone.
 * Call it only for a profile that is written: only there a missing key or a large timing matters.
 */
static enum ofp_result resolve(const struct profile *profile, enum format format,
                               const uint8_t *card, struct settings *out, struct ofp_place *place)
{
    uint32_t *v = out->value;
    clear(out, sizeof *out);
    place->line = profile->line;
    for (enum key key = 0; key < SETTING_COUNT; key++) {
        const struct settings *from = &profile->only[format];
        if (!from->has[key])
            from = &profile->shared;
        place->key = key_rules[key].name;

        if (from->has[key]) {
            v[key] = from->value[key];
            for (size_t i = 0; key == CL_LIST && i < 5; i++)
                out->cl_bits[i] = from->cl_bits[i];
        } else if (is_required(key)) {
            return OFP_FILE_KEY_MISSING;
        } else if (key == CL_LIST) {
            set_cl_bit(out->cl_bits, v[CL]);
        } else {
            v[key] = by_rule(key, v, format, card);
        }

        /* Section 3.3: a finer timing matters only if "fine" is true. */
        if (v[key] > TIMING_MAX && (!is_finer(key) || v[FINE] != 0))
            return OFP_FILE_TIMING;
    }
    *place = (struct ofp_place){ 0, NULL };
    return OFP_DONE;
}

/* ---- 6. Building the 320 bytes (section 4) --------------------------------------------------- */

static bool is_written(const struct settings_file *file, unsigned n, enum format format)
{
    const struct settings *only = &file->profile[n].only[format];
    return file->wants[format] && n < file->profiles && !(only->has[SKIP] && only->value[SKIP]);
}

/*
 * Section 3.5: is an [[unknown]] forbidden to give this value to this byte? The writer and the reader
 * both ask here, so the reader can't make what the writer refuses. For a user voltage, the whole file
 * must be known.
 */
static bool is_forbidden(const struct settings_file *file, uint32_t position, uint8_t value)
{
    if (position == 643)
        return (value & 4) != 0; /* this bit says that XMP profile 3 exists */
    if (position >= layouts[FORMAT_EXPO].header && !file->wants[FORMAT_EXPO])
        return true; /* two more XMP profiles have their place there */
    if (is_user_voltage(position))
        return !is_written(file, 1, FORMAT_EXPO);
    return is_checksum(position)
           || is_one_of(position, always_forbidden, sizeof always_forbidden);
}

/* Writes one profile. Its bytes are 0 before, and stay 0 where nothing is stored. */
static void put_profile(uint8_t *to, enum format format, const struct settings *settings,
                        const uint8_t *card)
{
    const struct layout *layout = &layouts[format];
    for (size_t i = 0; i < layout->count; i++) {
        const struct field *field = &layout->fields[i];
        uint8_t *at = to + field->position;
        bool finer = field->form == COPY || is_finer(field->what);
        uint32_t value = field->form == COPY ? card[field->what] : settings->value[field->what];

        if (finer && settings->value[FINE] == 0)
            continue;
        if (field->form == VOLTAGE)
            at[0] = voltage_to_byte(value);
        else if (field->form == U16)
            put16(at, value);
        else if (field->form == CL_BITS)
            for (size_t n = 0; n < 5; n++)
                at[n] = settings->cl_bits[n];
        else
            at[0] = (uint8_t)value; /* a byte of the card, or at most 255 by key_rules */
    }
}

/* Section 4.2, first table, without the letters and position 3. */
static void put_xmp_header(uint8_t *to, const struct settings_file *file, const uint8_t *card)
{
    to[5] = file->has_pmic ? file->pmic[0] : card[198];
    to[6] = file->has_pmic ? file->pmic[1] : card[199];
    to[7] = 0x01; /* the meaning of these three isn't confirmed */
    to[8] = 0x03;
    to[9] = 0x12;
    for (unsigned n = 0; n < 3; n++) {
        size_t size = n < 2 && is_written(file, n, FORMAT_XMP) ? file->profile[n].name_size : 0;
        for (size_t i = 0; i < NAME_SIZE; i++)
            to[14 + NAME_SIZE * n + i] = i < size ? file->profile[n].name[i] : file->pad;
    }
}

/* Builds the whole profile area. `card` is only read: some values come from its public half. */
static enum ofp_result build(const struct settings_file *file, const uint8_t *card,
                             uint8_t area[AREA_SIZE], struct ofp_place *place)
{
    clear(area, AREA_SIZE);
    for (enum format format = 0; format < FORMAT_COUNT; format++) {
        const struct layout *layout = &layouts[format];
        uint8_t *header = area + IN_AREA(layout->header);
        bool any = false;

        if (!file->wants[format])
            continue;
        for (size_t i = 0; i < layout->letter_count; i++)
            header[i] = layout->letters[i];
        if (format == FORMAT_XMP)
            put_xmp_header(header, file, card);
        else
            header[4] = file->revision;

        for (unsigned n = 0; n < 2; n++) {
            struct settings settings;
            enum ofp_result result;
            if (!is_written(file, n, format))
                continue;
            any = true;
            result = resolve(&file->profile[n], format, card, &settings, place);
            if (result != OFP_DONE)
                return result;
            put_profile(area + IN_AREA(layout->profile[n]), format, &settings, card);
            if (format == FORMAT_XMP) {
                header[3] = (uint8_t)(header[3] + (n == 0 ? 1 : 2));
            } else {
                header[5] = (uint8_t)(header[5] + (n == 0 ? 0x03 : 0x30));
                if (settings.value[FINE] != 0)
                    header[6] = (uint8_t)(header[6] + (n == 0 ? 1 : 16));
            }
        }
        if (!any)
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

/* Is this an XMP user profile? Its 62 bytes aren't all 0, and their checksum follows them. */
static bool is_user_profile(const uint8_t *from)
{
    bool used = false;
    for (size_t i = 0; i < 62; i++)
        used = used || from[i] != 0;
    return used && checksum(from, 62) == get16(from + 62);
}

/*
 * Section 3.5: is the EXPO block also an XMP profile that no file names? XMP keeps profile 3 in bytes
 * 832-895 and a user profile in 896-959, each with its checksum at the end.
 * This is only about a finished card. build() must not ask it: the reader also builds drafts, whose
 * [[unknown]] are still missing.
 */
static bool holds_another_profile(const uint8_t area[AREA_SIZE])
{
    const uint8_t *third = area + IN_AREA(832), *user = area + IN_AREA(896);
    return has_letters(third, FORMAT_EXPO)
           && (checksum(third, 62) == get16(third + 62) || is_user_profile(user));
}

/* ---- 7. Reading the text (section 3) --------------------------------------------------------- */

struct parser {
    const uint8_t *at, *end; /* the rest of the current line, without its line break */
    struct settings_file *file;
    enum ofp_result why;      /* the reason of a refusal, set by fail() */
    struct ofp_place place;   /* the current line, and its key as soon as it is known */
    enum table table;         /* where the current line stands */
    size_t table_line;        /* the line of its header */
    size_t user_voltage_line; /* of the first [[unknown]] that touches one, or 0 */
    size_t forbidden_line;    /* of the first [[unknown]] that is wrong, or 0; parse() refuses it */
    bool seen_version;
    bool seen_table[TABLE_COUNT];
    bool seen_key[KEY_COUNT]; /* in this table */
    /* The last value of each kind. At its end, [[unknown]] finds "at" and "bytes" still here. */
    uint32_t number; /* a truth value is 0 or 1 */
    const uint8_t *text;
    size_t text_size;
    uint8_t list[LIST_MAX]; /* no key allows a number above 255 in a list */
    size_t list_size;
};

/* All functions of the parser return false after a refusal, so they can be joined with &&. */
static bool fail(struct parser *p, enum ofp_result why)
{
    p->why = why;
    return false;
}

/* For a problem that shows only at the end of a table: it belongs to the header. */
static bool fail_table(struct parser *p, enum key key, enum ofp_result why)
{
    p->place = (struct ofp_place){ p->table_line, key_rules[key].name };
    return fail(p, why);
}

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
 * Section 3 forbids the control characters U+0000 to U+001F and U+007F, except the tab. So a zero byte
 * or a lone CR is refused, and U+0080 to U+009F are fine.
 */
static size_t text_character(const uint8_t *at, const uint8_t *end)
{
    static const uint32_t least[5] = { 0, 0, 0x80, 0x800, 0x10000 }; /* that needs 2, 3, 4 bytes */
    uint32_t c = *at;
    size_t size = c < 0x80             ? 1
                  : (c & 0xE0) == 0xC0 ? 2
                  : (c & 0xF0) == 0xE0 ? 3
                  : (c & 0xF8) == 0xF0 ? 4
                                       : 0;
    if (size == 1)
        return c == '\t' || (c >= 0x20 && c != 0x7F) ? 1 : 0;
    if (size == 0 || (size_t)(end - at) < size)
        return 0;
    c &= 0x7Fu >> size;
    for (size_t i = 1; i < size; i++) {
        if ((at[i] & 0xC0) != 0x80)
            return 0;
        c = c << 6 | (at[i] & 0x3Fu);
    }
    /* too long a spelling, half of a UTF-16 pair, or past the end of Unicode */
    return c < least[size] || (c >= 0xD800 && c <= 0xDFFF) || c > 0x10FFFF ? 0 : size;
}

/* After an item only blanks and a comment may follow. */
static bool end_of_line(struct parser *p)
{
    skip_blanks(p);
    if (p->at < p->end && *p->at != '#')
        return fail(p, OFP_FILE_FORM);
    while (p->at < p->end) {
        size_t size = text_character(p->at, p->end);
        if (size == 0)
            return fail(p, OFP_FILE_COMMENT);
        p->at += size;
    }
    return true;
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
static bool read_number(struct parser *p, const struct key_rule *rule, uint32_t *number)
{
    uint32_t base = take(p, "0x") ? 16 : 10;
    const uint8_t *first = p->at;
    uint32_t n = 0;

    for (; p->at < p->end && digit(*p->at) < base; p->at++) {
        uint32_t d = digit(*p->at);
        if (n > (UINT32_MAX - d) / base)
            return fail(p, OFP_FILE_RANGE);
        n = n * base + d;
    }
    if (p->at == first || (base == 10 && *first == '0' && p->at - first > 1))
        return fail(p, OFP_FILE_VALUE);
    if (n < rule->min || n > rule->max || (n - rule->min) % rule->step != 0)
        return fail(p, OFP_FILE_RANGE);
    *number = n;
    return true;
}

/* Printable ASCII, without the two characters " and \. */
static bool is_text(uint8_t c)
{
    return c >= 0x20 && c <= 0x7E && c != '"' && c != '\\';
}

static bool read_text(struct parser *p)
{
    if (!take(p, "\""))
        return fail(p, OFP_FILE_VALUE);
    p->text = p->at;
    while (p->at < p->end && is_text(*p->at))
        p->at++;
    p->text_size = (size_t)(p->at - p->text);
    return take(p, "\"") || fail(p, OFP_FILE_VALUE);
}

static bool read_list(struct parser *p, const struct key_rule *rule)
{
    uint32_t number;
    p->list_size = 0;
    if (!take(p, "["))
        return fail(p, OFP_FILE_VALUE);
    do {
        skip_blanks(p);
        if (!read_number(p, rule, &number))
            return false;
        if (p->list_size == LIST_MAX)
            return fail(p, OFP_FILE_RANGE);
        p->list[p->list_size++] = (uint8_t)number;
        skip_blanks(p);
    } while (take(p, ","));
    return take(p, "]") || fail(p, OFP_FILE_VALUE);
}

static bool read_value(struct parser *p, const struct key_rule *rule)
{
    switch (rule->kind) {
    case NUMBER: return read_number(p, rule, &p->number);
    case TEXT: return read_text(p);
    case LIST: return read_list(p, rule);
    default: /* TRUTH */
        p->number = take(p, "true");
        return p->number || take(p, "false") || fail(p, OFP_FILE_VALUE);
    }
}

static void store_setting(struct parser *p, enum key key)
{
    struct profile *profile = &p->file->profile[p->file->profiles - 1];
    struct settings *to = p->table == PROFILE       ? &profile->shared
                          : p->table == PROFILE_XMP ? &profile->only[FORMAT_XMP]
                                                    : &profile->only[FORMAT_EXPO];
    to->has[key] = true;
    if (key != CL_LIST)
        to->value[key] = p->number;
    for (size_t i = 0; key == CL_LIST && i < p->list_size; i++)
        set_cl_bit(to->cl_bits, p->list[i]);
}

/* Stores a value, and checks what a range in key_rules can't say. */
static bool store(struct parser *p, enum key key)
{
    struct settings_file *file = p->file;
    const uint8_t *text = p->text;
    size_t size = p->text_size;
    bool good = true, both;

    switch (key) {
    case NAME:
        good = size <= NAME_SIZE;
        for (size_t i = 0; good && i < size; i++)
            file->profile[file->profiles - 1].name[i] = text[i];
        file->profile[file->profiles - 1].name_size = (uint8_t)(good ? size : 0);
        break;
    case VERSION:
        return equals(text, size, "0.1") || fail(p, OFP_FILE_VERSION);
    case FORMATS:
        both = equals(text, size, "xmp+expo");
        file->wants[FORMAT_XMP] = both || equals(text, size, "xmp");
        file->wants[FORMAT_EXPO] = both || equals(text, size, "expo");
        good = file->wants[FORMAT_XMP] || file->wants[FORMAT_EXPO];
        break;
    case PMIC:
        good = file->has_pmic = p->list_size == 2;
        file->pmic[0] = p->list[0];
        file->pmic[1] = p->list[1];
        break;
    case PAD:
        file->pad = (uint8_t)p->number;
        break;
    case REVISION:
        good = size == 3 && digit(text[0]) <= 9 && text[1] == '.' && digit(text[2]) <= 9;
        if (good)
            file->revision = (uint8_t)(digit(text[0]) * 16 + digit(text[2]));
        break;
    case KIND:
        good = equals(text, size, "label") || equals(text, size, "report")
               || equals(text, size, "card") || equals(text, size, "measured");
        break;
    default:
        /* AT and BYTES wait for close_table(). Free text never changes a byte (section 3.6). */
        if (key < SETTING_COUNT)
            store_setting(p, key);
    }
    return good || fail(p, OFP_FILE_RANGE);
}

static bool read_key(struct parser *p)
{
    const uint8_t *name = p->at;
    enum key key = 0;

    while (p->at < p->end && *p->at != '=' && *p->at != ' ' && *p->at != '\t')
        p->at++;
    while (key < KEY_COUNT && !((key_rules[key].tables & ONLY_IN(p->table)) != 0
                                && equals(name, (size_t)(p->at - name), key_rules[key].name)))
        key++;
    /* Section 3.1: nothing but comments and empty lines may stand before the version. */
    if (!p->seen_version && key != VERSION)
        return fail(p, OFP_FILE_VERSION);
    if (key == KEY_COUNT)
        return fail(p, OFP_FILE_KEY);
    p->place.key = key_rules[key].name;
    if (p->seen_key[key])
        return fail(p, OFP_FILE_KEY_TWICE);
    p->seen_key[key] = p->seen_version = true;

    skip_blanks(p);
    if (!take(p, "="))
        return fail(p, OFP_FILE_FORM);
    skip_blanks(p);
    return read_value(p, &key_rules[key]) && store(p, key) && end_of_line(p);
}

/* At the end of a table: is it complete? A finished [[unknown]] goes into the layer. */
static bool close_table(struct parser *p)
{
    if (p->table == EVIDENCE && !p->seen_key[KIND])
        return fail_table(p, KIND, OFP_FILE_KEY_MISSING);
    if (p->table != UNKNOWN)
        return true;
    if (!p->seen_key[AT] || !p->seen_key[BYTES])
        return fail_table(p, p->seen_key[AT] ? BYTES : AT, OFP_FILE_KEY_MISSING);
    for (size_t i = 0; i < p->list_size; i++) {
        uint32_t position = p->number + (uint32_t)i;
        if (is_user_voltage(position)) {
            if (p->user_voltage_line == 0) /* too early to ask; close_file() does */
                p->user_voltage_line = p->table_line;
        } else if (position >= AREA_END || is_forbidden(p->file, position, p->list[i])) {
            if (p->forbidden_line == 0) /* read on: an earlier one may turn out to be wrong, too */
                p->forbidden_line = p->table_line;
            return true;
        }
        p->file->has_unknown[IN_AREA(position)] = true;
        p->file->unknown[IN_AREA(position)] = p->list[i];
    }
    return true;
}

/*
 * At the end of the file: is it complete? Only now it is known if profile 2 is written in EXPO, because
 * the second [[profile]], or its "skip", may stand behind an [[unknown]] (section 3.5).
 */
static bool close_file(struct parser *p)
{
    p->place = (struct ofp_place){ 0, NULL };
    if (!p->seen_version)
        return fail(p, OFP_FILE_VERSION);
    if (p->file->profiles == 0)
        return fail(p, OFP_FILE_PROFILES);
    if (!close_table(p))
        return false;
    /* All four user voltages have the same rule, and it doesn't ask for the value. */
    if (p->user_voltage_line != 0 && is_forbidden(p->file, user_voltages[0], 0)
        && (p->forbidden_line == 0 || p->user_voltage_line < p->forbidden_line))
        p->forbidden_line = p->user_voltage_line;
    return true;
}

static bool read_header(struct parser *p)
{
    enum table table = PROFILE;

    if (!p->seen_version)
        return fail(p, OFP_FILE_VERSION);
    while (table < TABLE_COUNT && !take(p, headers[table]))
        table++;
    if (table == TABLE_COUNT)
        return fail(p, OFP_FILE_TABLE);
    if (!close_table(p))
        return false;

    if (table == PROFILE) {
        if (p->file->profiles == 2)
            return fail(p, OFP_FILE_PROFILES);
        p->file->profile[p->file->profiles++].line = p->place.line;
        p->seen_table[PROFILE_XMP] = p->seen_table[PROFILE_EXPO] = false; /* they may come again */
    } else if ((table == PROFILE_XMP || table == PROFILE_EXPO) && p->file->profiles == 0) {
        return fail(p, OFP_FILE_TABLE_ALONE);
    } else if (table != UNKNOWN && p->seen_table[table]) {
        return fail(p, OFP_FILE_TABLE_TWICE);
    }
    p->seen_table[table] = true;
    p->table = table;
    p->table_line = p->place.line;
    clear(p->seen_key, sizeof p->seen_key);
    return end_of_line(p);
}

static enum ofp_result parse(const uint8_t *text, size_t size, struct settings_file *file,
                             struct ofp_place *place)
{
    struct parser p;
    size_t next = 0;
    bool good = true;

    clear(&p, sizeof p); /* so p.table is TOP and p.why is OFP_DONE */
    p.file = file;
    start_file(file);
    while (good && next < size) {
        p.place = (struct ofp_place){ p.place.line + 1, NULL };
        p.at = text + next;
        while (next < size && text[next] != '\n')
            next++;
        p.end = text + next;
        if (next < size && p.end > p.at && p.end[-1] == '\r')
            p.end--; /* CR LF; a CR alone ends no line */
        next += next < size;
        skip_blanks(&p);
        good = p.at == p.end || *p.at == '#' ? end_of_line(&p)
               : *p.at == '['                ? read_header(&p)
                                             : read_key(&p);
    }
    if (good)
        close_file(&p);
    if (p.forbidden_line != 0) { /* it stands before any other error, because that one ends the loop */
        p.table_line = p.forbidden_line;
        fail_table(&p, AT, OFP_FILE_UNKNOWN);
    }
    *place = p.place;
    return p.why;
}

/* ---- 8. Describing a card (section 5) -------------------------------------------------------- */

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

/*
 * Reads one profile, the opposite of put_profile(), and notes a value for every key of the format.
 * A number that the key can't hold, such as a timing of 0, becomes the nearest one that it can; at the
 * end [[unknown]] puts the byte right. Speed and ticks aren't stored, so they are guessed. FINE is
 * true here, so that leave_out() sees the finer timings; choose_fine() decides later.
 */
static enum ofp_result take_profile(const uint8_t *from, enum format format, struct settings *out)
{
    static const uint8_t ticks[4][2] = { { CL, TAA_PS }, { TRCD, TRCD_PS }, { TRP, TRP_PS },
                                         { TRAS, TRAS_PS } };
    const struct layout *layout = &layouts[format];
    uint32_t *v = out->value;

    for (size_t i = 0; i < layout->count; i++) {
        const struct field *field = &layout->fields[i];
        const struct key_rule *rule;
        const uint8_t *at = from + field->position;
        uint32_t value = field->form == U16 ? get16(at) : at[0];

        if (field->form == COPY)
            continue; /* `what` is a card byte here, not a key */
        rule = &key_rules[field->what];
        out->has[field->what] = true;
        if (field->form == VOLTAGE) {
            value = byte_to_voltage(at[0], field->what);
            if (value == 0)
                return OFP_CARD_VOLTAGE;
        } else if (field->form == CL_BITS) {
            out->has[CL_LIST] = false; /* a list can't be empty */
            for (size_t n = 0; n < 5; n++) {
                out->cl_bits[n] = at[n];
                out->has[CL_LIST] = out->has[CL_LIST] || at[n] != 0;
            }
        } else {
            value = value < rule->min ? rule->min : value > rule->max ? rule->max : value;
        }
        v[field->what] = value;
    }
    v[FINE] = 1;
    out->has[FINE] = true;
    v[SPEED] = nearest_speed(v[TCK_PS]);
    out->has[SPEED] = true;
    for (size_t i = 0; i < 4; i++) {
        v[ticks[i][0]] = nearest_ticks(ticks[i][0], v[TCK_PS], v[ticks[i][1]]);
        out->has[ticks[i][0]] = true;
    }
    return OFP_DONE;
}

/* Builds the area and counts the bytes that differ from the card. A refused file counts as worst. */
static unsigned count_wrong(const struct settings_file *file, const uint8_t *card,
                            uint8_t area[AREA_SIZE])
{
    struct ofp_place place; /* nobody wants to know it here */
    unsigned wrong = 0;
    if (build(file, card, area, &place) != OFP_DONE)
        return AREA_SIZE + 1;
    for (uint32_t position = AREA; position < AREA_END; position++)
        if (area[IN_AREA(position)] != card[position] && !is_checksum(position))
            wrong++;
    return wrong;
}

/*
 * Section 5: a tool should leave out every value that the rules already give. So we try it: a key
 * goes if the file describes the card as well as before. A required key stays, because the writer
 * refuses the file without it. FINE stays, because choose_fine() is about it.
 */
static void leave_out(struct settings_file *file, struct settings *settings, const uint8_t *card)
{
    uint8_t area[AREA_SIZE];
    unsigned wrong = count_wrong(file, card, area);
    for (enum key key = 0; key < SKIP; key++) {
        unsigned without;
        if (!settings->has[key] || key == FINE)
            continue;
        settings->has[key] = false;
        without = count_wrong(file, card, area);
        if (without <= wrong)
            wrong = without;
        else
            settings->has[key] = true;
    }
}

/*
 * Section 5: `fine` is true for a format if that leaves fewer unknown bytes. We build every choice and
 * count. In EXPO one byte, 838, says for both profiles if they have finer timings, so one profile alone
 * can't be judged. If two choices are equally good, the one with false. Call it after leave_out(): only
 * then every finer timing has its best form for true. For false these keys do nothing, so they go.
 */
static void choose_fine(struct settings_file *file, enum format format, const uint8_t *card)
{
    uint8_t area[AREA_SIZE];
    unsigned best = 0, least = AREA_SIZE + 1;
    for (unsigned choice = 0; choice < 4; choice++) { /* bit 0 is for profile 1, bit 1 for profile 2 */
        unsigned wrong;
        for (unsigned n = 0; n < 2; n++)
            file->profile[n].only[format].value[FINE] = choice >> n & 1;
        wrong = count_wrong(file, card, area);
        if (wrong < least) {
            least = wrong;
            best = choice;
        }
    }
    for (unsigned n = 0; n < 2; n++) {
        struct settings *only = &file->profile[n].only[format];
        bool fine = (best >> n & 1) != 0;
        only->value[FINE] = fine;
        only->has[FINE] = only->has[FINE] && fine != (format == FORMAT_EXPO);
        for (enum key key = TRRD_L_PS; key <= TRTP_PS; key++)
            only->has[key] = only->has[key] && fine;
    }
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
        bool xmp_only = (key_rules[key].tables & ONLY_IN(PROFILE_EXPO)) == 0;
        if (!from->has[key] || !(same || xmp_only || !in_xmp || !in_expo))
            continue;
        profile->shared.has[key] = true;
        profile->shared.value[key] = from->value[key];
        for (size_t i = 0; key == CL_LIST && i < 5; i++)
            profile->shared.cl_bits[i] = from->cl_bits[i];
        xmp->has[key] = expo->has[key] = false;
    }
}

/*
 * Where does a name end, if it is filled up with `pad`? Where the fewest bytes are left for
 * [[unknown]]: inside the name a character that no name can hold, behind it everything but `pad`. If
 * two ends are equally good, the shorter name.
 */
static size_t name_length(const uint8_t *name, uint8_t pad)
{
    size_t best = 0, wrong = 0, least;
    for (size_t i = 0; i < NAME_SIZE; i++)
        wrong += name[i] != pad;
    least = wrong; /* for a name without any character */
    for (size_t i = 0; i < NAME_SIZE; i++) {
        /* one character more: this byte isn't behind the name any longer, but inside it */
        wrong = wrong - (name[i] != pad) + !is_text(name[i]);
        if (wrong < least) {
            least = wrong;
            best = i + 1;
        }
    }
    return best;
}

/* Reads the names as if they were filled up with `pad`. */
static void take_names(const uint8_t *names, uint8_t pad, struct settings_file *file)
{
    file->pad = pad;
    for (unsigned n = 0; n < 2; n++, names += NAME_SIZE) {
        struct profile *profile = &file->profile[n];
        size_t size = is_written(file, n, FORMAT_XMP) ? name_length(names, pad) : 0;
        profile->name_size = (uint8_t)size;
        for (size_t i = 0; i < size; i++)
            profile->name[i] = is_text(names[i]) ? names[i] : '?';
    }
}

/* Section 5: a profile is there if the letters of its format are, and its tck_ps isn't 0. */
static bool is_there(const uint8_t *card, unsigned n, enum format format)
{
    const struct layout *layout = &layouts[format];
    return has_letters(card + layout->header, format)
           && get16(card + layout->profile[n] + layout->tck_at) != 0;
}

/* Everything of section 5 except the text itself. */
static enum ofp_result describe(const uint8_t *card, struct settings_file *file)
{
    const uint8_t *xmp = card + layouts[FORMAT_XMP].header;
    uint8_t revision = card[layouts[FORMAT_EXPO].header + 4], area[AREA_SIZE];
    unsigned wrong;

    start_file(file);
    for (enum format format = 0; format < FORMAT_COUNT; format++) {
        file->wants[format] = is_there(card, 0, format) || is_there(card, 1, format);
        if (file->wants[format] && file->profiles == 0)
            file->profiles = 1;
        if (is_there(card, 1, format))
            file->profiles = 2;
    }
    if (file->profiles == 0)
        return OFP_CARD_NO_PROFILE;

    for (unsigned n = 0; n < file->profiles; n++) {
        for (enum format format = 0; format < FORMAT_COUNT; format++) {
            struct settings *only = &file->profile[n].only[format];
            if (is_there(card, n, format)) {
                const uint8_t *from = card + layouts[format].profile[n];
                enum ofp_result result = take_profile(from, format, only);
                if (result != OFP_DONE)
                    return result;
            } else if (file->wants[format]) {
                only->has[SKIP] = true;
                only->value[SKIP] = 1;
            }
        }
    }
    if (file->wants[FORMAT_XMP]) {
        file->pmic[0] = xmp[5];
        file->pmic[1] = xmp[6];
        file->has_pmic = xmp[5] != card[198] || xmp[6] != card[199];
        take_names(xmp + 14, 0, file);
        wrong = count_wrong(file, card, area);
        take_names(xmp + 14, 32, file);
        if (wrong < count_wrong(file, card, area))
            take_names(xmp + 14, 0, file);
    }
    if (file->wants[FORMAT_EXPO] && revision >> 4 <= 9 && (revision & 15) <= 9)
        file->revision = revision;

    for (enum format format = 0; format < FORMAT_COUNT; format++) {
        for (unsigned n = 0; n < file->profiles; n++)
            leave_out(file, &file->profile[n].only[format], card);
        choose_fine(file, format, card);
    }
    for (unsigned n = 0; n < file->profiles; n++)
        share(&file->profile[n], is_there(card, n, FORMAT_XMP), is_there(card, n, FORMAT_EXPO));

    count_wrong(file, card, area);
    for (uint32_t position = AREA; position < AREA_END; position++) {
        size_t i = IN_AREA(position);
        if (area[i] == card[position] || is_checksum(position))
            continue;
        if (is_forbidden(file, position, card[position]))
            return OFP_CARD_FORBIDDEN; /* for example a voltage of a profile that isn't there */
        file->has_unknown[i] = true;
        file->unknown[i] = card[position];
    }
    return OFP_DONE;
}

/* ---- 9. Printing the text (section 3) -------------------------------------------------------- */

struct printer {
    uint8_t *to;
    size_t size, max;
    bool full;
};

static void print_byte(struct printer *out, uint8_t byte)
{
    if (out->size < out->max)
        out->to[out->size++] = byte;
    else
        out->full = true;
}

static void print(struct printer *out, const char *text)
{
    for (; *text != '\0'; text++)
        print_byte(out, (uint8_t)*text);
}

/* Base 10, or base 16 with "0x" and two digits, as people write bytes. */
static void print_number(struct printer *out, uint32_t number, uint32_t base)
{
    char digits[11]; /* 4294967295 has ten, and a zero byte follows */
    size_t first = 10;
    digits[first] = '\0';
    do {
        digits[--first] = "0123456789ABCDEF"[number % base];
        number /= base;
    } while (number != 0 || (base == 16 && first == 9));
    print(out, base == 16 ? "0x" : "");
    print(out, digits + first);
}

static void print_key(struct printer *out, enum key key)
{
    print(out, key_rules[key].name);
    print(out, " = ");
}

static void print_text(struct printer *out, enum key key, const uint8_t *text, size_t size)
{
    print_key(out, key);
    print(out, "\"");
    for (size_t i = 0; i < size; i++)
        print_byte(out, text[i]);
    print(out, "\"\n");
}

static void print_list(struct printer *out, enum key key, const uint8_t *list, size_t size)
{
    print_key(out, key);
    for (size_t i = 0; i < size; i++) {
        print(out, i == 0 ? "[" : ", ");
        print_number(out, list[i], key == CL_LIST ? 10 : 16);
    }
    print(out, "]\n");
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
        if (key == CL_LIST) {
            uint8_t list[40];
            size_t size = 0;
            for (uint8_t bit = 0; bit < 40; bit++)
                if ((settings->cl_bits[bit / 8] >> bit % 8 & 1) != 0)
                    list[size++] = (uint8_t)(20 + 2 * bit);
            print_list(out, key, list, size);
            continue;
        }
        print_key(out, key);
        if (key_rules[key].kind == TRUTH)
            print(out, settings->value[key] ? "true" : "false");
        else
            print_number(out, settings->value[key], 10);
        print(out, "\n");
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
        if (profile->name_size > 0)
            print_text(out, NAME, profile->name, profile->name_size);
        print_settings(out, &profile->shared, PROFILE);
        print_settings(out, &profile->only[FORMAT_XMP], PROFILE_XMP);
        print_settings(out, &profile->only[FORMAT_EXPO], PROFILE_EXPO);
    }

    if (file->has_pmic || file->pad != 32)
        print(out, "\n[xmp]\n");
    if (file->has_pmic)
        print_list(out, PMIC, file->pmic, 2);
    if (file->pad != 32)
        print(out, "pad = 0\n");
    if (file->revision != 0x10) {
        uint8_t text[3] = { (uint8_t)('0' + (file->revision >> 4)), '.',
                            (uint8_t)('0' + (file->revision & 15)) };
        print(out, "\n[expo]\n");
        print_text(out, REVISION, text, 3);
    }

    for (size_t i = 0, size; i < AREA_SIZE; i += size + 1) {
        for (size = 0; size < LIST_MAX && i + size < AREA_SIZE && file->has_unknown[i + size];)
            size++;
        if (size == 0)
            continue;
        print(out, "\n[[unknown]]\n");
        print_key(out, AT);
        print_number(out, AREA + (uint32_t)i, 10);
        print(out, "\n");
        print_list(out, BYTES, file->unknown + i, size);
        if (size == LIST_MAX)
            size--; /* the next byte may be unknown too, so it must not be passed over */
    }
}

/* ---- 10. The public functions ---------------------------------------------------------------- */

/* From the text to the 320 finished bytes. `card` has passed check_card(). */
static enum ofp_result text_to_area(const uint8_t *text, size_t size, const uint8_t *card,
                                    uint8_t area[AREA_SIZE], struct ofp_place *place)
{
    struct settings_file file;
    enum ofp_result result = parse(text, size, &file, place);
    if (result == OFP_DONE)
        result = build(&file, card, area, place);
    return result == OFP_DONE && holds_another_profile(area) ? OFP_FILE_ANOTHER_PROFILE : result;
}

enum ofp_result ofp_write(const uint8_t *file, size_t file_size, uint8_t *card, size_t card_size,
                          struct ofp_place *place)
{
    uint8_t area[AREA_SIZE];
    struct ofp_place here = { 0, NULL };
    enum ofp_result result = check_card(card, card_size);

    if (result == OFP_DONE)
        result = text_to_area(file, file_size, card, area, &here);
    if (place != NULL)
        *place = here;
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
    struct ofp_place place;
    if (text_to_area(text, size, card, area, &place) != OFP_DONE)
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
    if (holds_another_profile(card + AREA))
        return OFP_CARD_ANOTHER_PROFILE;
    result = card_to_text(card, &out);
    if (result == OFP_DONE)
        result = confirm(card, file, out.size);
    if (result == OFP_DONE)
        *file_size = out.size;
    return result;
}

int ofp_has_hidden_profile(const uint8_t *card, size_t card_size)
{
    return card_size == OFP_CARD_SIZE && is_user_profile(card + AREA_END);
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
    case OFP_CARD_FORBIDDEN:
        return "the card has something that OFP must not describe, for example XMP profile 3";
    case OFP_CARD_ANOTHER_PROFILE:
        return "the EXPO bytes of the card would also be another XMP profile";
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
    case OFP_FILE_UNKNOWN:
        return "this [[unknown]] touches a byte that it must leave alone, see SPEC.md section 3.5";
    case OFP_FILE_ANOTHER_PROFILE:
        return "the EXPO bytes would also be another XMP profile, by chance or because of an "
               "[[unknown]]; another tras_ps in [profile.expo] helps, for example 1 more";
    case OFP_NO_ROOM: return "there is not enough room for the file";
    case OFP_NOT_CONFIRMED: return "internal check failed: the text doesn't give the same card";
    }
    return "unknown result";
}
