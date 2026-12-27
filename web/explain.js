/* Plain sentences: what a byte is, what a line does, and why a file is refused.
   Everything here returns strings. The page shows them with textContent only. */

import { AREA, FIELD_AT, FIELDS, isFine, KEYS, REQUIRED, XMP_ONLY } from './fields.js';
import { hiddenIn } from './hidden.js';

const big = n => n.toLocaleString('en-US');
const hex = b => b.toString(16).toUpperCase().padStart(2, '0');
const and = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list.at(-1);
const capital = s => s && s[0].toUpperCase() + s.slice(1);

/** Names of the origins, in the order of ORIGINS in ofp.js. */
export const ORIGIN_NAMES = ['Unused', 'From the file', 'From the card', 'A rule', 'Marker', 'Unknown', 'Checksum'];

/** The number in a field, as the card stores it. */
export function stored(card, f) {
  return f.len === 2 ? card[f.at] | card[f.at + 1] << 8 : card[f.at];
}
const millivolts = b => (b >> 5) * 1000 + (b & 31) * 50;

/** A value with its unit, and once more in the unit that people say aloud. */
function human(key, raw) {
  const unit = KEYS[key].unit;
  if (unit === 'mV') return `${big(millivolts(raw))} mV = ${(millivolts(raw) / 1000).toFixed(2)} V`;
  if (unit === 'ps') return raw >= 100 ? `${big(raw)} ps = ${raw / 1000} ns` : `${raw} ps`;
  return unit ? `${big(raw)} ${unit}` : String(raw);
}

/** How the rules of section 3.2 lead to a value: { math, result }, or null if the file states it. */
export function working(index, card, f) {
  const { key, profile: n, format } = f;
  if (index.find(n, format, key)) return null;
  const number = k => Number(index.find(n, format, k).value);
  const field = k => stored(card, FIELD_AT.find(g => g.key === k && g.profile === n && g.format === format && g.kind === 'value'));
  const k = KEYS[key];
  if (key === 'tck_ps') return { math: `2,000,000 / ${big(number('speed'))}, rounded down`, result: Math.floor(2e6 / number('speed')) };
  if (k.ticks) return { math: `${number(k.ticks)} ticks × ${big(field('tck_ps'))} ps`, result: number(k.ticks) * field('tck_ps') };
  if (key === 'trc_ps') return { math: `tras_ps ${big(field('tras_ps'))} + trp_ps ${big(field('trp_ps'))}`, result: field('tras_ps') + field('trp_ps') };
  if (key === 'tfaw_ps') return { math: `card byte 84, which is ${card[84]}, × 2,000,000 / ${big(number('speed'))}, rounded down`, result: Math.floor(card[84] * 2e6 / number('speed')) };
  if (k.card) return { math: `copied from bytes ${k.card} and ${k.card + 1} of the card`, result: card[k.card] | card[k.card + 1] << 8 };
  return null;
}

/** Where the byte stands, counted like in the tables of SPEC.md. */
function place(byte, f) {
  if (f.format === 'xmp') return `${f.block.name}, position ${byte - f.block.at}`;
  return byte < 842 || byte > 921 ? `EXPO, position ${byte - 832}` : `EXPO profile ${byte < 882 ? 1 : 2}, position ${(byte - 842) % 40}`;
}

/** The latencies that one byte of the bit field stands for. */
const latencies = (b, i) => [...Array(8).keys()].filter(bit => b >> bit & 1).map(bit => 20 + 2 * (8 * i + bit));

/** A byte that the file writes itself: what its place is for, so that nobody takes it for a mystery. */
function written(byte, f, now) {
  const { index, card } = now, says = 'The file writes this byte with [[unknown]], and not with a key.';
  const profile = f.profile === undefined ? '' : ` of profile ${f.profile + 1}`, k = KEYS[f.key];
  const [value, place] = {
    value: () => [f.key, `Its place belongs to ${f.key}${profile}: ${k.title}.`],
    copy: () => [`Goes with ${f.key}`, `Its place goes with ${f.key}${profile}, and holds a copy of byte ${f.copy} of the card.`],
    latencies: () => ['cl_list', `Its place belongs to cl_list${profile}: the CAS latencies that it supports.`],
    name: () => ['Name', `Its place belongs to the name${profile}.`],
    letters: () => [f.format === 'xmp' ? '0C 4A 30' : `EXPO, letter “${'EXPO'[byte - f.at]}”`, `Its place belongs to the letters by which a motherboard finds ${f.block.format}.`],
    profiles: () => ['Which profiles', `Its place says which profiles ${f.format === 'xmp' ? 'XMP' : 'EXPO'} holds.`],
    fineflags: () => ['Finer timings', 'Its place says which profiles have the finer timings.'],
    revision: () => [`Revision ${card[byte] >> 4}.${card[byte] & 15}`, 'Its place belongs to the revision of EXPO.'],
    pmic: () => ['pmic', 'Its place belongs to pmic, the maker of the power chip.'],
  }[f.kind]?.() ?? ['Unknown', 'Nobody has explained it in public, so nobody can say what it does.'];
  const used = index.used(f) && k;
  const instead = value === 'Unknown' ? '' : !index.asks(f.format) ? ` But this file doesn't ask for ${f.block.format}${f.format === 'expo' ? `, and then ${byte < 896 ? 'a third XMP profile' : 'a user profile of XMP'} can stand here` : ''}.`
    : f.profile < 2 && !index.written(f.profile, f.format) ? ` But that profile isn't written in ${f.block.format}.` : '';
  return { value, ...used && f.kind === 'value' ? { number: human(f.key, stored(card, f)) } : {}, text: `${says} ${place}${instead}` };
}

/** One byte: { title, where, value, text, from, lines, twin }. `twin` is the same value in the other format. */
export function aboutByte(byte, { index, card, origins }) {
  const f = FIELD_AT[byte - AREA], origin = origins[byte - AREA], at = byte - f.at, lines = index.linesOf(byte);
  const out = { title: `Byte ${byte}`, where: place(byte, f), hex: hex(card[byte]), origin, from: ORIGIN_NAMES[origin], lines, value: '', text: '', twin: null };
  if (index.carried(byte)) return { ...out, from: 'From [[unknown]]', ...written(byte, f, { index, card }) };
  const here = index.asks(f.format), stands = here && (f.profile === undefined || f.profile > 1 || index.written(f.profile, f.format));
  const off = !here ? `This file doesn't ask for ${f.block.format}, so the byte stays 0.` : `Profile ${f.profile + 1} isn't written in ${f.block.format}, so the byte stays 0.`;
  const half = f.len === 2 ? (at ? 'High byte of ' : 'Low byte of ') : '';
  if (!stands && f.kind !== 'empty' && f.kind !== 'name') return { ...out, value: f.key ?? '', text: f.kind === 'checksum' ? 'Checksum of a block that isn\'t used. For zeros it is 0.' : off };
  switch (f.kind) {
    case 'empty': return { ...out, value: 'Unused', text: 'The specification leaves this byte empty. It is always 0.' };
    case 'letters': return { ...out, value: f.format === 'xmp' ? '0C 4A 30' : `EXPO, letter “${'EXPO'[at]}”`, text: f.format === 'xmp' ? 'These three bytes say that XMP 3.0 starts here.' : 'These four letters say that EXPO starts here.' };
    case 'unconfirmed': return { ...out, value: 'Unknown', text: 'Nobody has explained this byte in public. The specification writes 01 03 12 here, and says that other values exist.' };
    case 'checksum': return { ...out, value: 'Checksum', text: `CRC-16 of bytes ${f.block.at} to ${f.at - 1}, low byte first. It is calculated last, so any change in this block changes it too.` };
    case 'profiles': return { ...out, value: 'Which profiles', text: `Says that this format holds profile ${and([0, 1].filter(n => index.written(n, f.format)).map(n => n + 1))}.${f.format === 'expo' ? ' Nobody has explained its bits 1 and 5.' : ''}` };
    case 'fineflags': {
      const with8 = [0, 1].filter(n => index.written(n, 'expo') && index.fine(n, 'expo')).map(n => n + 1);
      return { ...out, value: 'Finer timings', text: with8.length ? `Says that the eight finer timings are there for profile ${and(with8)}.` : 'Says that no profile has the eight finer timings.' };
    }
    case 'revision': return { ...out, value: `Revision ${card[byte] >> 4}.${card[byte] & 15}`, text: index.revision ? 'The revision of EXPO that the file asks for.' : 'The revision of EXPO. It is 1.0 when the file says nothing.' };
    case 'pmic': return { ...out, value: 'pmic', text: index.pmic ? 'Maker of the power chip, from the file.' : `Maker of the power chip, copied from byte ${198 + at} of the card.` };
    case 'name': {
      const letter = card[byte] >= 32 && card[byte] < 127 ? String.fromCharCode(card[byte]) : '';
      if (!here) return { ...out, value: 'Name', text: off };
      if (origin === 1) return { ...out, value: `Name, letter “${letter}”`, text: `Letter ${at + 1} of 16 in the name of profile ${f.profile + 1}. EXPO has no place for a name.` };
      return { ...out, value: 'Name', text: `${f.profile === 2 ? 'The name of a third profile, which this format of file doesn\'t have.' : `The rest of the name of profile ${f.profile + 1}.`} It is filled with ${card[byte] ? 'spaces' : 'zeros'}.` };
    }
    case 'latencies': {
      const list = latencies(card[byte], at), all = [0, 1, 2, 3, 4].flatMap(i => latencies(card[f.at + i], i));
      return { ...out, value: 'cl_list', text: `One bit for each CAS latency that the profile supports: ${and(all)}. This byte covers ${20 + 16 * at} to ${34 + 16 * at}${list.length ? ` and holds ${and(list)}` : ', and none of them is on'}.` };
    }
    case 'copy': return index.fine(f.profile, f.format)
      ? { ...out, value: `Goes with ${f.key}`, text: `Copied from byte ${f.copy} of the card. XMP keeps it behind ${f.key}.` }
      : { ...out, value: 'Finer timings', text: 'The eight finer timings aren\'t written here, so the byte stays 0. “fine = true” in [profile.xmp] turns them on.' };
  }
  // What is left is a value of a profile.
  const k = KEYS[f.key], raw = stored(card, f), how = working(index, card, f);
  if (!index.used(f)) return { ...out, value: f.key, text: `${capital(k.title)}. The eight finer timings aren't written here, so the byte stays 0.` };
  const said = index.find(f.profile, f.format, f.key), twin = FIELD_AT.find(g => g.kind === 'value' && g.key === f.key && g.profile === f.profile && g.format !== f.format);
  const why = said ? '' : how ? ` ${capital(how.math)}${k.card ? '' : ` = ${big(how.result)} ps`}.` : k.rule ? ` ${k.rule}` : f.key === 'vddq_mv' ? ' The file says nothing, so it is the same as vdd_mv.' : '';
  return {
    ...out, value: f.key, number: human(f.key, raw), text: `${half}${half ? k.title : capital(k.title)}.${why}`,
    twin: twin && index.used(twin) ? { at: twin.at, format: twin.block.format, same: stored(card, twin) === raw } : null,
  };
}

/** Is this byte written by [[unknown]]? The module says so. It gives three bytes that nobody can explain the same mark. */
const direct = ({ index, origins }, byte) => origins[byte - AREA] === 5 && (FIELD_AT[byte - AREA].kind !== 'unconfirmed' || !!index.carried(byte));

/** Does an XMP profile with a right checksum stand at `at`? `check` knows only the place of profile 1, so a copy of it goes there. */
const sealed = (card, at, check) => !!(check(Uint8Array.from(card).copyWithin(704, at, at + 64)) & 2);

/** What the voltages on the card are, for the lines above the board: { lines, standard }.

    A file can hide a voltage: [[unknown]] can switch a profile off that is there, or write one that OFP doesn't
    know. So the numbers come from the bytes, and every place where a profile can stand is looked at, whatever
    the letters, the clock and byte 643 say. A line is { side, words, volts: [[words, higher]], lost }, and the odd ones come first.
    `standard` is what ordinary DDR5 uses, if a voltage is higher. `check` gives one bit for each right checksum.
    `own` is the reader's card before the change, if there is one. A line with `lost` says what the new card no longer has. */
export function onCard(now, check, own) {
  const { card } = now, odd = [], lines = [];
  let high = false, pump = false;
  /** The voltages of the profile at `at`, as words. The order of the bytes is VPP, VDD, VDDQ, -, VMC in XMP, and VDD, VDDQ, VPP in EXPO. */
  const volts = (at, xmp) => {
    const [vdd, vddq, vpp, vmc] = (xmp ? [1, 2, 0, 4] : [0, 1, 2]).map(i => millivolts(card[at + i]));
    const say = (name, mv, usual) => [`${name} ${(mv / 1000).toFixed(2)} V`, mv > usual];
    high ||= Math.max(vdd, vddq) > 1100;
    pump ||= vpp > 1800;
    // DDR5 has no standard for VMC, so there is nothing to compare it with.
    return [say('VDD', vdd, 1100), say('VDDQ', vddq, 1100), ...vpp === 1800 ? [] : [say('VPP', vpp, 1800)], ...!xmp || vmc === 1100 ? [] : [say('VMC', vmc)]];
  };
  const holds = (words, at, xmp) => odd.push({ side: 'both', words: `${words} hold`, volts: volts(at, xmp) });
  const any = (at, xmp) => (xmp ? [0, 1, 2, 4] : [0, 1, 2]).some(i => card[at + i]);
  const starts = (at, letters) => [...letters].every((c, i) => card[at + i] === c.charCodeAt());
  const xmp = starts(640, '\x0C\x4A\x30'), expo = starts(832, 'EXPO');
  for (const [name, format, at, there] of [['XMP 1', 'xmp', 704, xmp], ['XMP 2', 'xmp', 768, xmp], ['EXPO 1', 'expo', 842, expo], ['EXPO 2', 'expo', 882, expo]]) {
    const word = key => stored(card, FIELD_AT.find(f => f.at >= at && f.key === key)), tick = word('tck_ps');
    if (there && tick) { // SPEC.md, section 5
      // A card holds the length of a tick. The speed is the multiple of 100 that gives this length, or else what it really is.
      const round = Math.floor(2e4 / tick) * 100, speed = round && Math.floor(2e6 / round) === tick ? round : Math.round(2e6 / tick);
      lines.push({ side: format, words: `${name}: ${speed} MT/s, CL ${2 * Math.round(word('taa_ps') / tick / 2)},`, volts: volts(at, format === 'xmp') });
    } else if (any(at, format === 'xmp')) holds(`${name} looks absent, but its bytes`, at, format === 'xmp');
  }
  // XMP can keep a third profile where EXPO stands. Then byte 643 names it, and its first voltages may even spell EXPO.
  if (card[643] & 4) holds('XMP 3 is switched on in byte 643, and its bytes', 832, true);
  else if (any(832, true) && (!expo || sealed(card, 832, check))) holds('XMP 3 looks absent, but its bytes', 832, true);
  // Behind it XMP has a place for a user's profile. The same bytes are ordinary timings if a key wrote a second EXPO
  // profile, which byte 882 proves, because [[unknown]] can't write there. But they can be both, and then a checksum fits.
  const timings = card[882] && ![896, 897, 898, 900].some(b => direct(now, b)) && !sealed(card, 896, check);
  if (!timings && any(896, true)) holds('As an XMP user profile, bytes 896 to 959', 896, true);
  // The second user profile stands behind our 320 bytes. No file can reach it, so only the reader's own card can bring one.
  // Other things may stand there too, or 255 everywhere. A profile has a right checksum.
  if (any(960, true) && sealed(card, 960, check)) holds('As an XMP user profile, bytes 960 to 1023', 960, true);
  if (own && own.subarray(896, 960).some((b, i) => b !== card[896 + i]) && own.subarray(896, 960).some(b => b) && sealed(own, 896, check)) {
    odd.unshift({ side: 'both', words: 'Your card has an XMP user profile in bytes 896 to 959. The new card loses it.', volts: [], lost: true });
  }
  let n = 0;
  for (let b = AREA; b < AREA + 320; b++) n += direct(now, b);
  if (n) lines.push({ side: 'both', words: `[[unknown]] writes ${n} of the 320 bytes`, volts: [] });
  const standard = [high && '1.10 V', pump && 'VPP 1.80 V'].filter(Boolean).join(', ');
  return { lines: [...odd, ...lines], standard: standard && `Standard DDR5: ${standard}` };
}

const LINES = Object.assign(Object.create(null), {
  ofp: 'The version of the format. It must stand first.',
  formats: 'Which formats to write: "xmp+expo", "xmp" or "expo".',
  name: 'The name of the profile, up to 16 characters. Only XMP has a place for it.',
  cl_list: 'All CAS latencies that the profile supports. Only XMP stores them.',
  fine: 'Whether the eight finer timings are written.',
  skip: 'Leaves this profile out of this format.',
  pmic: 'The maker of the power chip, two bytes. Only XMP stores it.',
  pad: 'The byte that fills the rest of the names in XMP: 0 or 32, which is a space.',
  revision: 'The revision of EXPO, one digit, a dot, one digit.',
  at: 'The place of the first of these bytes, 640 to 959.',
  bytes: 'Bytes that the file writes itself, after all its keys.',
  kind: 'Where the numbers come from: "label", "report", "card" or "measured".',
  '[[profile]]': 'Starts a profile. A file has one or two.',
  '[profile.xmp]': 'Values of this profile for XMP only.',
  '[profile.expo]': 'Values of this profile for EXPO only.',
  '[xmp]': 'Settings of the XMP header.', '[expo]': 'Settings of the EXPO header.',
  '[[unknown]]': 'Bytes that the file writes itself, after all its keys. It is meant for bytes that nobody has explained.',
  '[evidence]': 'Says where the numbers come from.',
});

/** The field in which the number of a line ends up, for lines that count in ticks or MT/s. */
const HOME = { speed: 'tck_ps', cl: 'taa_ps', trcd: 'trcd_ps', trp: 'trp_ps', tras: 'tras_ps' };

/** One line of an accepted file: what it means, and what the formats store. `fields` are the fields that it reaches. */
export function aboutLine(line, { index, card }, raw, fields) {
  const here = index.lines[line];
  if (!here) return raw.trim() ? 'This comment never changes a byte.' : 'This empty line changes nothing.';
  if (here.table === '[evidence]' && here.key) return (here.key === 'kind' ? LINES.kind : 'A note about where the numbers come from.') + ' It never changes a byte.';
  if (!here.key) return LINES[here.table] ?? '';
  const k = KEYS[here.key];
  if (k && !k.flag) {
    const homes = fields.filter(f => f.kind === 'value' && f.key === (HOME[here.key] ?? here.key));
    const values = [...new Set(homes.map(f => human(f.key, stored(card, f))))], formats = [...new Set(homes.map(f => f.block.format))];
    const what = HOME[here.key] === 'tck_ps' ? 'one tick' : 'it';
    return `${capital(k.title)}.${values.length === 1 ? ` ${formats.length === 2 ? 'XMP and EXPO both store' : `${formats[0]} stores`} ${what} as ${values[0]}.` : ''}`;
  }
  // Such bytes can also stand in a place that has a key. Then the key gets named.
  const taken = here.table === '[[unknown]]' ? [...new Set(fields.map(f => f.key ?? { latencies: 'cl_list', name: 'name', pmic: 'pmic', revision: 'revision' }[f.kind]).filter(Boolean))] : [];
  return (LINES[here.key] ?? '') + (taken.length ? ` Here they go to the place of ${and(taken.length > 4 ? [...taken.slice(0, 3), 'others'] : taken)}.` : '');
}

/** Why a line with a key reaches no byte, or '' if there is nothing to explain. */
export function whyNothing(line, index) {
  const { key, table } = index.lines[line] ?? {}, says = why => `It changes no byte in this file, because ${why}.`;
  if (!key || table === '[evidence]' || !(key in KEYS || key in LINES)) return '';
  if (table === '[[unknown]]') return says('another [[unknown]] covers the same bytes');
  const to = ['[xmp]', '[profile.xmp]'].includes(table) || XMP_ONLY.includes(key) || key === 'name' ? ['xmp'] : ['[expo]', '[profile.expo]'].includes(table) ? ['expo'] : ['xmp', 'expo'];
  const names = list => and(list.map(f => f.toUpperCase())), asked = to.filter(f => index.asks(f));
  if (!asked.length) return says(`it doesn't ask for ${names(to)}`);
  const n = index.profiles.findLastIndex(p => p.line <= line), written = asked.filter(f => index.written(n, f));
  if (n < 0 || key === 'skip') return '';
  if (!written.length) return says(`this profile is skipped in ${names(asked)}`);
  const live = isFine(key) ? written.filter(f => index.fine(n, f)) : written;
  if (!live.length) return says(`the finer timings aren't written in ${names(written)}`);
  const home = HOME[key] ?? key, mine = FIELDS.filter(f => f.profile === n && f.key === home && live.includes(f.format));
  if (mine.some(f => index.carried(f.at))) return says('[[unknown]] writes its bytes');
  return live.every(f => index.find(n, f, key)?.line !== line || home !== key && index.find(n, f, home)) ? says('something more exact wins') : '';
}

/** The allowed values, written the way they are typed into the file. */
function range(key) {
  const k = KEYS[key];
  if (key === 'cl') return 'an even number from 20 to 98';
  return `a whole number from ${k.min} to ${k.max}${k.unit === 'mV' ? ', in steps of 50' : ''}`;
}

/* ---- refusals ---- */

const TABLE_KEYS = {
  '': ['formats'], '[xmp]': ['pmic', 'pad'], '[expo]': ['revision'], '[[unknown]]': ['at', 'bytes'],
  '[evidence]': ['kind', 'by', 'date', 'source', 'note'],
  '[[profile]]': [...Object.keys(KEYS).filter(k => k !== 'skip'), 'name', 'cl_list'],
  '[profile.xmp]': [...Object.keys(KEYS), 'cl_list'],
  '[profile.expo]': Object.keys(KEYS).filter(k => !XMP_ONLY.includes(k)),
};
const TABLES = ['[[profile]]', '[profile.xmp]', '[profile.expo]', '[xmp]', '[expo]', '[[unknown]]', '[evidence]'];

/** How many letters differ, up to a small limit. */
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
function closest(word, list) {
  if (word.length > 24) return null;
  const [best] = list.map(w => [distance(word.toLowerCase(), w), w]).sort((a, b) => a[0] - b[0]);
  return best && best[0] <= (word.length < 4 ? 1 : 2) ? best[1] : null;
}
const short = s => s.length > 24 ? s.slice(0, 23) + '…' : s;

const VALUES = Object.assign(Object.create(null), {
  formats: 'formats must be "xmp+expo", "xmp" or "expo".',
  name: 'A name has up to 16 characters.',
  cl_list: 'cl_list is a list of even numbers from 20 to 98, like [36, 38, 40].',
  pmic: 'pmic is a list of exactly two bytes, like [0x0A, 0x88].',
  pad: 'pad must be 0 or 32.',
  revision: 'revision is one digit, a dot, one digit, like "1.0".',
  kind: 'kind must be "label", "report", "card" or "measured".',
  at: 'at must be a whole number from 640 to 959.',
  bytes: 'bytes is a list of 1 to 64 numbers from 0 to 255.',
  fine: 'fine must be true or false.', skip: 'skip must be true or false.',
});

/** Why the module refused a file, in words for the line where it happened. */
export function whyNot({ kind, line }, text, index) {
  const raw = text.split(/\r?\n/)[line - 1] ?? '', { key, table } = index.lines[line] ?? {};
  // Only a comment may hold a character that isn't ASCII. A hidden one is hard to find without its name.
  const code = raw.split('#', 1)[0].trim(), [hidden] = hiddenIn(raw.split('#', 1)[0].replace(/\r$/, ''));
  if (hidden) return `This line holds a hidden character, ${hidden}. Delete it, or type the line again.`;
  switch (kind) {
    case 'version': return code.startsWith('ofp') ? 'This page knows only version "0.1".' : 'The file must start with ofp = "0.1". Only comments may stand before it.';
    case 'form': {
      if (/^\[/.test(code)) return `OFP doesn't know this form. A table looks like [[profile]] or [xmp].`;
      if (code.startsWith('=')) return 'The key is missing. A line looks like cl = 38.';
      if (!code.includes('=')) return 'This line needs a key, an equals sign and a value, like cl = 38.';
      if (/^["']/.test(code)) return 'A key stands without quotes.';
      if (!/^\w+\s*=/.test(code)) return 'A key is one word of letters, digits and _, like speed.';
      const value = code.slice(code.indexOf('=') + 1).trim();
      if (!value) return 'The value is missing.';
      if (/^[+-]/.test(value)) return 'Numbers have no sign.';
      if (/^\d+[.,]\d/.test(value)) return 'Only whole numbers are allowed.';
      if (/^\d+_/.test(value)) return 'Numbers are written without _.';
      if (/^0\d/.test(value)) return 'A number can\'t start with 0.';
      if (value.startsWith('"')) return 'Text stands between two quotes, and holds only plain letters, digits and signs, without \\.';
      if (/,\s*]$/.test(value)) return 'No comma stands after the last number of a list.';
      if (value.startsWith('[')) return 'A list holds 1 to 64 whole numbers, like [36, 38, 40].';
      if (value.startsWith("'")) return 'Text stands between double quotes, like "0.1".';
      if (/^(true|false)$/i.test(value)) return 'true and false are written in small letters.';
      if (/^0X/.test(value)) return 'A hexadecimal number starts with 0x, with a small x.';
      if (/^(\d+|0x[\da-fA-F]+)$/.test(value)) return 'This number is too large.';
      if (value === '0x') return 'After 0x come the digits 0 to 9 and A to F, like 0x1F.';
      return 'This isn\'t a whole number, a text in quotes, true, false or a list.';
    }
    case 'name': {
      if (!key) { const near = closest(code, TABLES); return `OFP doesn't know the table ${short(code)}.${near ? ` Do you mean ${near}?` : ''}`; }
      const near = closest(key, TABLE_KEYS[table] ?? []);
      if (table === '[profile.expo]' && XMP_ONLY.includes(key)) return `${key} exists only in XMP, so it can't stand in [profile.expo].`;
      if (near) return `OFP doesn't know ${short(key)}. Do you mean ${near}?`;
      const home = Object.keys(TABLE_KEYS).find(t => t && TABLE_KEYS[t].includes(key));
      return home ? `${short(key)} doesn't belong ${table ? `in ${table}` : 'here'}. Its place is ${home}.` : `OFP doesn't know the key ${short(key)}.`;
    }
    case 'twice': return key ? `${short(key)} is already there.` : `${short(code)} is already there, and may appear only once${code.startsWith('[profile.') ? ' for each profile' : ''}.`;
    case 'value': {
      if (key === 'name' && !index.lines[line].value.startsWith('"')) return 'A name stands in quotes, like "MY-KIT".';
      if (key && VALUES[key]) return VALUES[key];
      if (key && KEYS[key]) return index.lines[line].value.startsWith('"') ? `${key} must be a number, without quotes.` : `${key} must be ${range(key)}.`;
      if (key) return 'This must be a text in quotes.';
      if (code === '[[unknown]]') return 'These bytes must be 0 to 255, stay inside 640 to 959, and not touch a checksum or a voltage.';
      return 'A timing of this profile works out to more than 65,535, and that doesn\'t fit.';
    }
    case 'missing': {
      if (code === '[[unknown]]') return '[[unknown]] needs both at and bytes.';
      if (code === '[evidence]') return '[evidence] needs kind, for example kind = "label".';
      const n = index.profiles.findIndex(p => p.line === line);
      const gone = REQUIRED.filter(k => ['xmp', 'expo'].some(f => index.written(n, f) && !index.find(n, f, k)));
      return `This profile still needs ${and(gone)}.`;
    }
    case 'profiles': {
      if (code.startsWith('[profile.')) return `${code} must stand below a [[profile]].`;
      if (!index.profiles.length) return 'The file has no [[profile]] yet.';
      if (index.profiles.length > 2) return 'A file holds one or two profiles, not more.';
      return 'Every profile is skipped in one of the formats. At least one must stay.';
    }
    default: return 'This file can\'t be read.';
  }
}

/** Why a card is refused. `check` gives one bit for each block with a right checksum. */
export function whyNotCard({ kind }, card, check) {
  if (card.length !== 1024) return `A card has exactly 1,024 bytes. This file has ${big(card.length)}.`;
  if (kind === 'noprofile') return 'This card has no XMP and no EXPO profile.';
  if (kind === 'voltage') return 'This card holds a voltage that OFP doesn\'t allow.';
  if (card[2] !== 0x12) return 'This isn\'t the card of a DDR5 module: its byte 2 isn\'t hexadecimal 12.';
  const healthy = check(card);
  const bad = ['XMP header', 'XMP profile 1', 'XMP profile 2', 'EXPO'].filter((_, i) => !(healthy >> i & 1));
  // A third XMP profile stands where EXPO would be.
  if (bad.join() === 'EXPO' && card[643] & 4 && sealed(card, 832, check)) {
    return 'This card holds XMP profile 3. This version of OFP can\'t describe such a card yet: see section 8 of SPEC.md.';
  }
  return `This card is damaged: the checksum of ${bad.length ? and(bad) : 'its public part'} doesn't fit.`;
}
