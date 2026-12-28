/* Files that put a voltage on the card where a reader of the file doesn't look. Used by words.mjs and browser.mjs.

   Most ways to do that are forbidden (SPEC.md, section 3.5). `refused` holds such files, each with the line, the kind
   and the sentence of its refusal. The other ways are allowed. `attacks` holds those, each with the lines
   that must stand above the board, because the page says what the bytes hold. */

/** CRC-16 as in SPEC.md, section 4.4. */
export function crc(bytes) {
  let c = 0;
  for (const b of bytes) { c ^= b << 8; for (let i = 0; i < 8; i++) c = (c & 0x8000 ? c << 1 ^ 0x1021 : c << 1) & 0xFFFF; }
  return c;
}
const profile = (mv, more = '') => `[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = ${mv}\n${more}`;
const unknown = (at, bytes) => `[[unknown]]\nat = ${at}\nbytes = [${[...bytes].join(', ')}]\n`;
const start = 'ofp = "0.1"\n', xmpOnly = start + 'formats = "xmp"\n', far = '\n'.repeat(120);
const line = (name, volts = '1.10', speed = 6000, cl = 38) => `${name}: ${speed} MT/s, CL ${cl}, VDD ${volts} V, VDDQ ${volts} V`;
export const count = n => `[[unknown]] writes ${n} of the 320 bytes`;
const user = (vdd, more = '') => `As an XMP user profile, bytes 896 to 959 hold VDD ${vdd} V, VDDQ ${vdd} V${more}`;

/** A user profile of XMP as a real card has it, with 2.10 V and a right checksum. It belongs to bytes 896 or 960. */
export function userProfile() {
  const body = [0x30, 0x42, 0x42, 0, 0x42, 0x4D, 1, 0, 2, ...Array(53).fill(0)], sum = crc(body);
  return Uint8Array.from([...body, sum & 255, sum >> 8]);
}
/** An XMP profile of 64 bytes. All its voltages except VPP are 2.10 V, more than any key allows. */
const block = [0x30, 0x42, 0x42, 0, 0x42, 0x4D, 1, 0, 2, 0, 0, 0, 0, 0x6E, 0x31, 0x6E, 0x31, 0x6E, 0x31, 0x76, 0x65, 0xE4, 0x96, 0x30, 0x75, 0x27, 1, 0xA0, 0, 0x82, ...Array(30).fill(0), 2, 0];
/** Four voltage bytes in a row can spell EXPO. This is a third XMP profile with a right checksum that starts with these letters. */
const letters = [69, 88, 80, 79, 34, 77, 1, 0, 2, 0], rest = [0, 0, 0, 49, 110, 49, 118, 101, 228, 150, 48, 117, 39, 1, 160, 0, 130, ...Array(20).fill(0)];

const seal = (card, from, to) => { const c = crc(card.subarray(from, to)); return [c & 255, c >> 8]; };
/** With these two bytes in front, the checksum of EXPO is also right for bytes 896 to 959 alone. */
const hinge = card => seal(card, 832, 894).reverse();
/** The line of the first table that starts with this word. */
const lineOf = (text, table) => text.split('\n').indexOf(table) + 1;

/** Each file with the lines above the board. */
export function attacks() {
  return {
    'a voltage far below': [start + profile(1100) + far + '[profile.xmp]\nvdd_mv = 1500\n[profile.expo]\nvdd_mv = 1450\n', [line('XMP 1', '1.50'), line('EXPO 1', '1.45')]],
    'a second profile far below': [start + profile(1100) + far + profile(1500, 'vpp_mv = 2100\n'), [line('XMP 1'), line('XMP 2', '1.50') + ', VPP 2.10 V', line('EXPO 1'), line('EXPO 2', '1.50') + ', VPP 2.10 V']],
    'a user profile with a wrong checksum over a second EXPO profile': [start + profile(1100) + profile(1100) + unknown(896, block), [user('2.10', ', VMC 2.10 V'), line('XMP 1'), line('XMP 2'), line('EXPO 1'), line('EXPO 2'), count(62)]],
    'the same byte twice': [start + profile(1100) + unknown(839, [1, 2]) + unknown(840, [3]), [line('XMP 1'), line('EXPO 1'), count(2)]],
    'one of the three unexplained bytes': [start + profile(1100) + unknown(648, [3]), [line('XMP 1'), line('EXPO 1'), count(1)]],
    // And three files with nothing to hide.
    'two ordinary profiles': [start + profile(1100) + profile(1100), [line('XMP 1'), line('XMP 2'), line('EXPO 1'), line('EXPO 2')]],
    'only XMP': [xmpOnly + profile(1100), [line('XMP 1')]],
    'only EXPO': [start + 'formats = "expo"\n' + profile(1100), [line('EXPO 1')]],
  };
}

/** Each file with { kind, line, says }. Line 0 stands for the whole file: then no line is wrong by itself.
    `write` turns a text into a card, because some files need the checksum of another one. */
export function refused(write) {
  const both = start + profile(1250), normal = write(both), one = write(start + profile(1100));
  // A user profile without [[unknown]]: ordinary timings of a second EXPO profile are the voltages.
  const keys = tras => start + profile(1100) + profile(1100, `[profile.xmp]\nskip = true\n[profile.expo]\ntras_ps = ${tras}\ntrc_ps = ${0x4230}\ntwr_ps = ${0x42}\ntrfc1_ns = ${0x4D42}\ntrfc2_ns = 1\ntrfcsb_ns = 2\n`);
  const [high, low] = hinge(write(keys(1)));
  const table = (text, says) => [text, { kind: 'forbidden', line: lineOf(text, '[[unknown]]'), says }], chance = text => [text, { kind: 'ambiguous', line: 0, says: /tras_ps in \[profile\.expo\].*almost always helps, for example 1 more: tras_ps = \d+/ }];
  const plain = (speed, cl, t, tras, mv) => `[[profile]]\nspeed = ${speed}\ncl = ${cl}\ntrcd = ${t}\ntrp = ${t}\ntras = ${tras}\nvdd_mv = ${mv}\n`;
  return {
    'a third XMP profile that starts with the letters EXPO': table(xmpOnly + profile(1100) + unknown(643, [5]) + unknown(832, letters) + unknown(845, rest) + unknown(885, [...Array(9).fill(0), 236, 57]), /Byte 643 .*XMP profile 3/),
    'the EXPO block is a third XMP profile too': table(both + unknown(643, [5]) + unknown(894, seal(normal, 832, 894)), /Byte 643 .*XMP profile 3/),
    'the EXPO block is a third XMP profile that isn\'t switched on': chance(both + unknown(894, seal(normal, 832, 894))),
    'a third XMP profile that isn\'t switched on': table(xmpOnly + profile(1100) + unknown(832, block.slice(0, 10)) + unknown(845, block.slice(13, 50)) + unknown(885, block.slice(53)), /doesn't ask for EXPO.*byte 832 .*XMP profile 3/),
    'a third XMP profile without voltages': table(xmpOnly + profile(1100) + unknown(643, [5]), /Byte 643 .*XMP profile 3/),
    'a user profile behind EXPO': (([text, r]) => [text, { ...r, line: r.line + 3 }])(table(start + profile(1100) + unknown(894, hinge(one)) + unknown(896, block), /no second profile in EXPO.*byte 896 .*voltage of an XMP user profile/)),
    'a user profile behind a made-up second EXPO profile': table(start + profile(1100) + unknown(886, [0x4D, 1]) + unknown(896, block), /Byte 886 .*clock/),
    'a user profile without [[unknown]]': chance(keys(high | low << 8)),
    'wrong letters of XMP': table(start + profile(1100) + far + '[profile.xmp]\nvdd_mv = 1500\n' + unknown(642, [0x31]), /Byte 642 .*letters of XMP/),
    'wrong letters of EXPO': table(start + profile(1100) + far + '[profile.expo]\nvdd_mv = 1500\n' + unknown(835, [0x50]), /Byte 835 .*letters of EXPO/),
    'no clock in both formats': table(start + profile(1500) + unknown(709, [0, 0]) + unknown(846, [0, 0]), /Byte 709 .*clock/),
    'no clock in XMP': table(start + profile(1100) + far + '[profile.xmp]\nvdd_mv = 1500\n' + unknown(709, [0, 0]), /Byte 709 .*clock/),
    'no clock in the second profiles': table(start + profile(1100) + profile(1500) + unknown(773, [0, 0]) + unknown(886, [0, 0]), /Byte 773 .*clock/),
    'only a clock in the second profile': table(start + profile(1100) + unknown(773, [0x4D, 1]), /Byte 773 .*clock/),
    // Nobody built these two. They came out of a search through ordinary files, one of about 30,000.
    'an ordinary file with one profile, by chance': chance(start + plain(6800, 30, 43, 84, 1100)),
    'an ordinary file with two profiles, by chance': chance(start + plain(8000, 28, 43, 104, 1450) + plain(7600, 40, 39, 82, 1400)),
  };
}
