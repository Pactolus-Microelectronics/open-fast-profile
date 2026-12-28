/* What the 320 bytes are, and which lines of the file they come from.

   The tables follow SPEC.md, sections 3.2, 4.2 and 4.3. Nothing here decides
   whether a file is right: only the WebAssembly module does. `Index` is therefore
   used only on a text that the module has accepted. test/map.mjs changes every
   value of every file in the suite, one at a time, and checks that no byte moves
   that this map doesn't connect with the changed line. */

export const AREA = 640, LENGTH = 320;

/** The parts as they stand on the card: [name, first byte, length]. */
export const BLOCKS = [
  { id: 'xmp', format: 'XMP', name: 'XMP header', at: 640, len: 64 },
  { id: 'xmp1', format: 'XMP', name: 'XMP profile 1', at: 704, len: 64 },
  { id: 'xmp2', format: 'XMP', name: 'XMP profile 2', at: 768, len: 64 },
  { id: 'expo', format: 'EXPO', name: 'EXPO', at: 832, len: 128 },
];

const tick = (ticks, title) => ({ unit: 'ps', ticks, title });
const card = (from, title, unit = 'ps') => ({ unit, card: from, title });

/** Every key: its unit, the rule that gives it when it is missing, and what it means. */
export const KEYS = {
  speed: { unit: 'MT/s', min: 3200, max: 12800, step: 200, title: 'data rate' },
  cl: { unit: 'ticks', min: 20, max: 98, step: 2, title: 'CAS latency, the wait between asking for data and getting it' },
  trcd: { unit: 'ticks', min: 1, max: 999, step: 1, title: 'time from opening a row to reading from it' },
  trp: { unit: 'ticks', min: 1, max: 999, step: 1, title: 'time to close a row' },
  tras: { unit: 'ticks', min: 1, max: 999, step: 1, title: 'time that a row must stay open' },
  vdd_mv: { unit: 'mV', min: 1000, max: 1500, step: 50, title: 'memory voltage' },
  vddq_mv: { unit: 'mV', min: 1000, max: 1500, step: 50, title: 'output voltage' },
  vpp_mv: { unit: 'mV', min: 1500, max: 2100, step: 50, title: 'pump voltage', rule: 'It is 1,800 mV when the file says nothing.' },
  vmc_mv: { unit: 'mV', min: 1000, max: 1500, step: 50, title: 'memory controller voltage', rule: 'It is 1,100 mV when the file says nothing.' },
  tck_ps: { unit: 'ps', title: 'length of one tick' },
  taa_ps: tick('cl', 'CAS latency, the wait between asking for data and getting it'),
  trcd_ps: tick('trcd', 'time from opening a row to reading from it'),
  trp_ps: tick('trp', 'time to close a row'),
  tras_ps: tick('tras', 'time that a row must stay open'),
  trc_ps: { unit: 'ps', title: 'time from opening a row to opening the next one' },
  twr_ps: card(40, 'time that a write needs before its row may close'),
  trfc1_ns: card(42, 'length of a normal refresh', 'ns'),
  trfc2_ns: card(44, 'length of a fine refresh', 'ns'),
  trfcsb_ns: card(46, 'length of a refresh of one bank', 'ns'),
  trrd_l_ps: card(70, 'time between opening two rows, same bank group'),
  tccd_l_ps: card(73, 'time between two reads, same bank group'),
  tccd_l_wr_ps: card(76, 'time between two writes, same bank group'),
  tccd_l_wr2_ps: card(79, 'time between two full writes, same bank group'),
  tfaw_ps: { unit: 'ps', title: 'time window for opening four rows' },
  tccd_l_wtr_ps: card(85, 'time from a write to a read, same bank group'),
  tccd_s_wtr_ps: card(88, 'time from a write to a read, another bank group'),
  trtp_ps: card(91, 'time from a read to closing its row'),
  command_rate: { unit: 'ticks', min: 0, max: 3, step: 1, title: 'command rate', rule: 'It is 2 when the file says nothing.' },
  boost: { unit: '', min: 0, max: 255, step: 1, title: 'a set of switches' },
  fine: { flag: true }, skip: { flag: true },
};
for (const k of Object.values(KEYS)) if (k.unit === 'ps' || k.unit === 'ns') Object.assign(k, { min: 1, max: 65535, step: k.unit === 'ps' ? 100 : 5 });
Object.setPrototypeOf(KEYS, null); // a file may hold a key called "constructor"
export const REQUIRED = ['speed', 'cl', 'trcd', 'trp', 'tras', 'vdd_mv'];
export const XMP_ONLY = ['vmc_mv', 'command_rate', 'boost', 'cl_list'];

const TIMES = ['taa_ps', 'trcd_ps', 'trp_ps', 'tras_ps', 'trc_ps', 'twr_ps', 'trfc1_ns', 'trfc2_ns', 'trfcsb_ns'];
const FINE_EXPO = ['trrd_l_ps', 'tccd_l_ps', 'tccd_l_wr_ps', 'tccd_l_wr2_ps', 'tfaw_ps', 'tccd_l_wtr_ps', 'tccd_s_wtr_ps', 'trtp_ps'];
/** The finer timings in the order of XMP, each with the card byte that is copied behind it. */
const FINE_XMP = [['trrd_l_ps', 72], ['tccd_l_wr_ps', 78], ['tccd_l_wr2_ps', 81], ['tccd_l_wtr_ps', 87], ['tccd_s_wtr_ps', 90], ['tccd_l_ps', 75], ['trtp_ps', 93], ['tfaw_ps', 84]];

/** All fields, in order: { at, len, kind, key, format ('xmp' or 'expo'), profile (0, 1 or none), block, pos }. */
export const FIELDS = [];
{
  const add = (at, len, kind, more = {}) => {
    const block = BLOCKS.find(b => at >= b.at && at < b.at + b.len);
    FIELDS.push({ at, len, kind, format: at < 832 ? 'xmp' : 'expo', block, pos: at - block.at, ...more });
  };
  const value = (at, len, key, profile) => add(at, len, 'value', { key, profile });
  add(640, 3, 'letters'); add(643, 1, 'profiles'); add(644, 1, 'empty'); add(645, 2, 'pmic'); add(647, 3, 'unconfirmed'); add(650, 4, 'empty');
  for (const n of [0, 1, 2]) add(654 + 16 * n, 16, 'name', { profile: n });
  add(702, 2, 'checksum');
  for (const n of [0, 1]) {
    const at = 704 + 64 * n;
    ['vpp_mv', 'vdd_mv', 'vddq_mv'].forEach((k, i) => value(at + i, 1, k, n));
    add(at + 3, 1, 'empty'); value(at + 4, 1, 'vmc_mv', n); value(at + 5, 2, 'tck_ps', n);
    add(at + 7, 5, 'latencies', { profile: n }); add(at + 12, 1, 'empty');
    TIMES.forEach((k, i) => value(at + 13 + 2 * i, 2, k, n));
    FINE_XMP.forEach(([k, copy], i) => { value(at + 31 + 3 * i, 2, k, n); add(at + 33 + 3 * i, 1, 'copy', { profile: n, copy, key: k }); });
    add(at + 55, 4, 'empty'); value(at + 59, 1, 'boost', n); value(at + 60, 1, 'command_rate', n); add(at + 61, 1, 'empty');
    add(at + 62, 2, 'checksum');
  }
  add(832, 4, 'letters'); add(836, 1, 'revision'); add(837, 1, 'profiles'); add(838, 1, 'fineflags'); add(839, 3, 'empty');
  for (const n of [0, 1]) {
    const at = 842 + 40 * n;
    ['vdd_mv', 'vddq_mv', 'vpp_mv'].forEach((k, i) => value(at + i, 1, k, n));
    add(at + 3, 1, 'empty'); value(at + 4, 2, 'tck_ps', n);
    TIMES.forEach((k, i) => value(at + 6 + 2 * i, 2, k, n));
    FINE_EXPO.forEach((k, i) => value(at + 24 + 2 * i, 2, k, n));
  }
  add(922, 36, 'empty'); add(958, 2, 'checksum');
}
/** The field of each of the 320 bytes. */
export const FIELD_AT = Array(LENGTH);
for (const f of FIELDS) for (let i = 0; i < f.len; i++) FIELD_AT[f.at - AREA + i] = f;

export const isFine = key => FINE_EXPO.includes(key);
const LINE = /^[ \t]*(?:(\[\[?[^\]]*\]\]?)|([A-Za-z0-9_]+)[ \t]*=[ \t]*("[^"]*"|\[[^\]]*\]|[A-Za-z0-9]+))/;
const numbers = list => list.slice(1, -1).split(',').map(Number);

/** Where each key of an accepted file stands. Lines are counted from 1. */
export class Index {
  constructor(text) {
    this.profiles = [];
    this.formats = { value: '"xmp+expo"' };
    this.pmic = this.pad = this.revision = null;
    this.unknown = []; // { at, from, bytes, values, count, lines }
    this.lines = [];   // for each line: the key that stands there, and where to find its value
    const fresh = () => Object.create(null);
    let table = fresh(), name = '';
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = i + 1, m = LINE.exec(raw);
      if (!m) return;
      if (m[1]) {
        name = m[1];
        this.lines[line] = { table: name };
        table = fresh();
        if (name === '[[profile]]') this.profiles.push({ line, both: table, xmp: fresh(), expo: fresh(), tables: { both: line } });
        else if (name === '[profile.xmp]' || name === '[profile.expo]') {
          const p = this.profiles.at(-1), f = name.slice(9, -1);
          if (p) { p[f] = table; p.tables[f] = line; }
        } else if (name === '[[unknown]]') this.unknown.push(Object.assign(table, { lines: [line] }));
        return;
      }
      const [, , key, value] = m;
      this.lines[line] = { table: name, key, value };
      table[key] = { line, value };
      if (name === '' && key === 'formats') this.formats = { line, value };
      if (name === '[xmp]' && (key === 'pmic' || key === 'pad')) this[key] = { line, value };
      if (name === '[expo]' && key === 'revision') this.revision = { line, value };
      if (name === '[[unknown]]') { table.lines.push(line); if (key === 'at') table.from = Number(value); else if (key === 'bytes') { table.values = numbers(value); table.count = table.values.length; } }
    });
  }
  /** Section 3.3: the table of the format, then [[profile]]. */
  find(n, format, key) {
    const p = this.profiles[n];
    return p?.[format][key] ?? p?.both[key];
  }
  asks(format) { return this.formats.value.includes(format); }
  /** Is this profile written in this format? */
  written(n, format) {
    return this.asks(format) && !!this.profiles[n] && this.find(n, format, 'skip')?.value !== 'true';
  }
  fine(n, format) {
    const said = this.find(n, format, 'fine');
    return said ? said.value === 'true' : format === 'expo';
  }
  /** The lines that give one value, the most important one first. */
  value(n, format, key) {
    const said = this.find(n, format, key);
    if (said) return [said.line];
    const of = k => this.value(n, format, k);
    const rule = KEYS[key].ticks ? [...of(KEYS[key].ticks), ...of('tck_ps')]
      : key === 'tck_ps' ? of('speed')
        : key === 'vddq_mv' ? of('vdd_mv')
          : key === 'trc_ps' ? [...of('tras_ps'), ...of('trp_ps')]
            : key === 'tfaw_ps' ? of('speed') : [];
    return [...new Set(rule)];
  }
  /** The [[unknown]] table that covers this byte, if there is one. The last one wins. */
  carried(byte) {
    return this.unknown.findLast(u => byte >= u.from && byte < u.from + u.count);
  }
  /** Does [[unknown]] write a part of this field? Then the keys alone no longer say what the card holds. */
  touched(f) {
    return !!(this.carried(f.at) ?? this.carried(f.at + f.len - 1));
  }
  /** All lines that this byte (640 to 959) comes from, the most important one first. */
  linesOf(byte) {
    const u = this.carried(byte);
    if (u) return [...u.lines].reverse();
    const f = FIELD_AT[byte - AREA], here = this.written(f.profile, f.format);
    switch (f.kind) {
      case 'value': return here && (!isFine(f.key) || this.fine(f.profile, f.format)) ? [...this.value(f.profile, f.format, f.key), ...(isFine(f.key) ? this.flag(f) : [])] : [];
      case 'copy': return here && this.fine(f.profile, f.format) ? this.flag(f) : [];
      case 'latencies': {
        if (!here) return [];
        const list = this.find(f.profile, 'xmp', 'cl_list') ?? this.find(f.profile, 'xmp', 'cl');
        return list ? [list.line] : [];
      }
      case 'name': {
        const name = f.profile < 2 && here && this.profiles[f.profile].both.name;
        const inside = name && byte - f.at < name.value.length - 2;
        return inside ? [name.line] : this.asks('xmp') ? [...(this.pad ? [this.pad.line] : []), ...(name ? [name.line] : [])] : [];
      }
      case 'profiles': return this.asks(f.format) ? [0, 1].filter(n => this.written(n, f.format)).map(n => this.profiles[n].line) : [];
      case 'fineflags': return [0, 1].filter(n => this.written(n, 'expo')).flatMap(n => this.flag({ profile: n, format: 'expo' }));
      case 'pmic': case 'revision': return this.asks(f.format) && this[f.kind] ? [this[f.kind].line] : [];
      default: return [];
    }
  }
  /** The line of `fine`, if the file has one for this format. */
  flag(f) {
    const said = this.find(f.profile, f.format, 'fine');
    return said ? [said.line] : [];
  }
  /** Does the file write this field at all? */
  used(f) {
    if (f.kind === 'empty' || !this.asks(f.format)) return false;
    if (f.kind === 'copy' || f.kind === 'value' && isFine(f.key)) return this.written(f.profile, f.format) && this.fine(f.profile, f.format);
    return f.kind === 'value' || f.kind === 'latencies' ? this.written(f.profile, f.format) : true;
  }
  /** All bytes that a line reaches. A header of a table stands for all its lines. */
  bytesOf(line) {
    const here = this.lines[line];
    if (!here) return [];
    const wanted = new Set([line]), all = keep => Array.from({ length: LENGTH }, (_, i) => AREA + i).filter(keep);
    if (here.key === 'formats' && here.table === '') return all(b => this.used(FIELD_AT[b - AREA]));
    if (here.key === 'skip') {
      const n = this.profiles.findIndex(p => p.xmp.skip?.line === line || p.expo.skip?.line === line), format = here.table.slice(9, -1);
      return all(b => { const f = FIELD_AT[b - AREA]; return f.format === format && (f.profile === n || f.kind === 'profiles' || f.kind === 'fineflags') && this.used(f); });
    }
    if (here.table && !here.key) for (let i = line + 1; this.lines[i]?.key || (i < this.lines.length && !this.lines[i]); i++) if (this.lines[i]) wanted.add(i);
    return all(b => this.linesOf(b).some(l => wanted.has(l)));
  }
}

/** The kinds of keys that a line can be nudged by, for the - and + buttons. */
export function step(key, value, up) {
  const k = KEYS[key];
  if (!k) return null;
  if (k.flag) return value === 'true' ? 'false' : 'true';
  const now = Number(value);
  if (!Number.isFinite(now)) return null;
  // To the next allowed step, so that 37 becomes 38 and not 39.
  const next = up ? (Math.floor(now / k.step) + 1) * k.step : (Math.ceil(now / k.step) - 1) * k.step;
  return String(Math.min(k.max, Math.max(k.min, next)));
}
