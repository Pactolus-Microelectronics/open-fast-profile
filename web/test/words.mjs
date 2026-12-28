/* Is it true what the page says about a byte?

     node web/test/words.mjs

   1. The name and the position of all 320 bytes come from the tables in SPEC.md, section 4.
      They are read from the document here, and not from fields.js.
   2. The number that the page shows is the number on the card, and its calculation ends there.
   3. "Copied from byte X of the card" is tried out: every byte of the card's public part
      changes once, and exactly the bytes with that sentence must follow.
   4. The line above the board, "XMP 1: 6000 MT/s, CL 38, VDD 1.25 V", is read from the bytes.
      Here it is built once more from the file, and both must be the same.
   5. The files in attacks.mjs hide a voltage. Each accepted one must get the lines that stand there, and each
      refused one the sentence that says why.
   6. A byte that [[unknown]] writes gets the name of its place in SPEC.md. One that it must not write gets the reason
      from the table in section 3.5. No accepted file leaves a voltage where the lines above the board don't look.
   7. A refused line gets a sentence that is true for this line, and not only for most of its kind.
   8. The same for a refused card. */
import { readFileSync, readdirSync } from 'node:fs';
import { KINDS, load } from '../ofp.js';
import { aboutByte, aboutLine, onCard, whyNot, whyNotCard } from '../explain.js';
import { FIELD_AT, Index } from '../fields.js';
import { attacks, count, crc, refused as refusedFiles } from './attacks.mjs';

const root = new URL('../../', import.meta.url), read = name => readFileSync(new URL(name, root), 'utf8');
const ofp = await load(readFileSync(new URL('../dist/ofp.wasm', import.meta.url)));
let bad = 0;
const fail = (...what) => { bad++; console.log('FAILED', ...what); };

/* ---- 1. the tables of SPEC.md ---- */
const spec = read('SPEC.md'), keys = text => [...text.matchAll(/`([a-z0-9_]+)`/g)].map(m => m[1]);
/** The rows of the first table behind `title`: { "13-30": "nine 16-bit numbers: ..." } */
function table(title) {
  const rows = spec.slice(spec.indexOf(title)).split('\n').slice(1), first = rows.findIndex(r => r.startsWith('|')), out = {};
  for (const r of rows.slice(first + 2)) { if (!r.startsWith('|')) break; const [, where, what] = r.split('|').map(s => s.trim()); out[where.replaceAll('–', '-')] = what; }
  return out;
}
const names = Array(320).fill('Unused'), places = Array(320);
const put = (at, len, name) => names.fill(name, at - 640, at - 640 + len);
const xmpHead = table('**Header, 64 bytes, from byte 640**'), xmp = table('**Profile, 64 bytes'), expoHead = table('**One block of 128 bytes, from byte 832**'), expo = table('**Profile, 40 bytes**');
put(640, 3, xmpHead['0-2'].replaceAll('`', '')); put(643, 1, 'Which profiles'); put(645, 2, keys(xmpHead['5-6'])[0]); put(647, 3, 'Unknown'); put(654, 48, 'Name'); put(702, 2, 'Checksum');
const nine = keys(xmp['13-30']), groups = [...spec.slice(spec.indexOf('The eight groups at 31')).split('If `fine`')[0].matchAll(/`([a-z0-9_]+)`\s+\((\d+)\)/g)], eight = keys(expo['24-39'].split('numbers:')[1]);
if (nine.length !== 9 || groups.length !== 8 || eight.length !== 8) fail('SPEC.md has another form than this test expects');
for (const n of [0, 1]) {
  const x = 704 + 64 * n, e = 842 + 40 * n;
  keys(xmp['0, 1, 2']).forEach((k, i) => put(x + i, 1, k)); put(x + 4, 1, keys(xmp['4'])[0]); put(x + 5, 2, keys(xmp['5-6'])[0]); put(x + 7, 5, keys(xmp['7-11'])[0]);
  nine.forEach((k, i) => { put(x + 13 + 2 * i, 2, k); put(e + 6 + 2 * i, 2, k); });
  groups.forEach(([, k], i) => { put(x + 31 + 3 * i, 2, k); put(x + 33 + 3 * i, 1, `Goes with ${k}`); });
  put(x + 59, 1, keys(xmp['59'])[0]); put(x + 60, 1, keys(xmp['60'])[0]); put(x + 62, 2, 'Checksum');
  keys(expo['0, 1, 2']).forEach((k, i) => put(e + i, 1, k)); put(e + 4, 2, keys(expo['4-5'])[0]);
  eight.forEach((k, i) => put(e + 24 + 2 * i, 2, k));
}
put(832, 4, 'EXPO'); put(836, 1, 'Revision'); put(837, 1, 'Which profiles'); put(838, 1, 'Finer timings'); put(958, 2, 'Checksum');
for (let b = 640; b < 960; b++) places[b - 640] = b < 704 ? `XMP header, position ${b - 640}` : b < 832 ? `XMP profile ${b < 768 ? 1 : 2}, position ${(b - 704) % 64}`
  : b < 842 || b > 921 ? `EXPO, position ${b - 832}` : `EXPO profile ${b < 882 ? 1 : 2}, position ${(b - 842) % 40}`;

/* ---- the files ---- */
const hex = name => Uint8Array.from(read(name).replace(/^#.*$/gm, '').match(/[0-9A-Fa-f]{2}/g).slice(0, 1024), h => parseInt(h, 16));
const write = (text, card) => { const w = ofp.write(new TextEncoder().encode(text), card); return w.ok ? { index: new Index(text), card: w.card, origins: w.origins } : null; };
const seal = card => { let c = 0; for (const b of card.subarray(0, 510)) { c ^= b << 8; for (let i = 0; i < 8; i++) c = (c & 0x8000 ? c << 1 ^ 0x1021 : c << 1) & 0xFFFF; } card[510] = c & 255; card[511] = c >> 8; return card; };
const base = hex('suite/card-a.hex'), files = readdirSync(new URL('suite/write/', root)).filter(f => f.endsWith('.toml')).map(f => [f, read('suite/write/' + f)]);
const all = 'ofp = "0.1"\n' + ['', ''].map(() => '[[profile]]\nname = "ABCDEFGHIJKLMNOP"\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250\n[profile.xmp]\nfine = true\n').join('');
files.push(['both profiles, everything on', all]);

const full = write(all, base);
for (let b = 640; b < 960; b++) {
  const a = aboutByte(b, full), want = names[b - 640];
  if (a.value !== want && !(['Name', 'EXPO', 'Revision'].includes(want) && a.value.startsWith(want))) fail(`byte ${b} is ${want}, and the page says ${a.value}`);
  if (a.where !== places[b - 640]) fail(`byte ${b} is at ${places[b - 640]}, and the page says ${a.where}`);
}

/* ---- 2. and 3. ---- */
let numbers = 0, copies = 0;
/** What a line says that a format stores, as numbers. */
const storedBy = (now, text) => text.split('\n').map((raw, i) => {
  const fields = [...new Set(now.index.bytesOf(i + 1).map(b => FIELD_AT[b - 640]))];
  return / stores? .* as ([\d,]+) /.exec(aboutLine(i + 1, now, raw, fields))?.[1];
});
const plain = new Map();
/** [[unknown]] can write one byte of a number that a key gives. Then the key no longer says what the card holds. */
function lineNumbers(name, text, now) {
  const own = text.split(/^\[\[unknown\]\]$/m)[0];
  if (own === text) return;
  if (!plain.has(own)) { const a = write(own, base); plain.set(own, a ? storedBy(a, own) : []); }
  const says = storedBy(now, text);
  plain.get(own).forEach((n, i) => { if (says[i] && says[i] !== n) fail(name, `line ${i + 1} gives ${n}, and the page says ${says[i]}`); });
}
for (const [name, text] of files) {
  const now = write(text, base);
  if (!now) { fail(name, 'is refused'); continue; }
  if (!/^\[(xmp|expo|evidence|\[profile\]|profile)/m.test(text.split(/^\[\[unknown\]\]$/m).slice(1).join(''))) lineNumbers(name, text, now);
  const claims = new Map(); // byte of the card -> the bytes that say they come from it
  for (let b = 640; b < 960; b++) {
    const a = aboutByte(b, now), f = FIELD_AT[b - 640];
    if (a.number) {
      const raw = f.len === 2 ? now.card[f.at] + 256 * now.card[f.at + 1] : now.card[f.at], shown = Number(a.number.replaceAll(',', '').match(/^\d+/)[0]);
      if (shown !== (f.key.endsWith('_mv') ? Math.floor(raw / 32) * 1000 + raw % 32 * 50 : raw)) fail(name, `byte ${b}: the card holds ${raw}, and the page says ${a.number}`);
      const sum = / = ([\d,]+) ps\.$/.exec(a.text);
      if (sum && Number(sum[1].replaceAll(',', '')) !== raw) fail(name, `byte ${b}: ${a.text} But the card holds ${raw}.`);
      numbers++;
    }
    const from = /copied from bytes? (\d+)(?: and (\d+))? of the card/i.exec(a.text) ?? /card byte (\d+)/i.exec(a.text);
    if (!from) continue;
    // Two bytes of the card make two bytes here. One byte that is calculated with can move both.
    const source = Number(from[2] && b !== f.at ? from[2] : from[1]);
    claims.set(source, [...claims.get(source) ?? [], b]);
  }
  for (let source = 0; source < 510; source++) {
    const moved = new Set();
    for (const flip of [1, 2, 4, 128]) {
      const card = Uint8Array.from(base); card[source] ^= flip;
      const after = write(text, seal(card));
      if (after) for (let b = 640; b < 960; b++) if (after.card[b] !== now.card[b] && FIELD_AT[b - 640].kind !== 'checksum') moved.add(b);
    }
    const said = claims.get(source) ?? [];
    if ([...moved].sort().join() !== [...said].sort().join()) fail(name, `byte ${source} of the card moves ${[...moved]}, and the page says ${said}`);
    copies += said.length;
  }
}

/* ---- 4. ---- */
const example = read('examples/ddr5-6000-cl38.ofp.toml'), volt = mv => `${(mv / 1000).toFixed(2)} V`;
// The suite has few speeds, so all of them come on top, each with the lowest and the highest latency.
for (let speed = 3200; speed <= 12800; speed += 100) for (const cl of [20, 98]) files.push([`speed ${speed}, cl ${cl}`, example.replace('speed = 6000', `speed = ${speed}`).replace('cl = 38', `cl = ${cl}`)]);
for (let mv = 1000; mv <= 1500; mv += 50) files.push([`${mv} mV`, example.replace('vdd_mv = 1250', `vdd_mv = 1100\nvddq_mv = ${mv}\nvpp_mv = ${mv + 600}\nvmc_mv = ${mv}`)]);
let lines = 0;
const whole = l => [l.words, l.volts.map(([words]) => words).join(', ')].filter(Boolean).join(' ');
for (const [name, text] of files) {
  const now = write(text, base);
  if (!now) { if (!/^speed/.test(name)) fail(name, 'is refused'); continue; } // a low speed with a high latency doesn't fit into 16 bits
  nothingHides(name, now);
  const own = new Set([...text.matchAll(/^at = (\w+).*\nbytes = \[(.*?)\]/gm)].flatMap(([, at, list]) => list.split(',').map((_, i) => Number(at) + i)));
  const want = [], higher = [], marked = [];
  for (const format of ['xmp', 'expo']) for (const n of [0, 1]) {
    if (!now.index.written(n, format)) continue;
    const say = key => { const s = now.index.find(n, format, key); return s && Number(s.value); }, tick = say('tck_ps') ?? Math.floor(2e6 / say('speed')), vdd = say('vdd_mv'), vddq = say('vddq_mv') ?? vdd, vpp = say('vpp_mv') ?? 1800, vmc = say('vmc_mv') ?? 1100;
    // With an exact tck_ps or taa_ps, `speed` and `cl` are no longer what the card says.
    const speed = say('tck_ps') ? Array.from({ length: 97 }, (_, i) => 3200 + 100 * i).find(s => Math.floor(2e6 / s) === tick) ?? Math.round(2e6 / tick) : say('speed');
    // [[unknown]] has the last word about the latency. SPEC.md, sections 4.2 and 4.3, say where it stands.
    const at = format === 'xmp' ? 717 + 64 * n : 848 + 40 * n, taa = own.has(at) || own.has(at + 1) ? now.card[at] + 256 * now.card[at + 1] : say('taa_ps');
    const cl = taa || say('tck_ps') ? 2 * Math.round((taa ?? say('cl') * tick) / tick / 2) : say('cl');
    want.push(`${format.toUpperCase()} ${n + 1}: ${speed} MT/s, CL ${cl}, VDD ${volt(vdd)}, VDDQ ${volt(vddq)}${vpp === 1800 ? '' : `, VPP ${volt(vpp)}`}${format === 'expo' || vmc === 1100 ? '' : `, VMC ${volt(vmc)}`}`);
    higher.push(vdd > 1100 || vddq > 1100, vpp > 1800 && 'VPP');
    marked.push(...[['VDD', vdd, 1100], ['VDDQ', vddq, 1100], ['VPP', vpp, 1800]].filter(([, mv, usual]) => mv > usual).map(([k, mv]) => `${k} ${volt(mv)}`));
  }
  if (own.size) want.push(count(own.size));
  // Over a second EXPO profile, [[unknown]] may write the place of a user profile. Its voltages get a line then.
  if ([896, 897, 898, 900].some(b => own.has(b)) && [896, 897, 898, 900].some(b => now.card[b])) {
    const [vpp, vdd, vddq, , vmc] = [...now.card.slice(896, 901)].map(b => (b >> 5) * 1000 + (b & 31) * 50);
    want.unshift(`As an XMP user profile, bytes 896 to 959 hold VDD ${volt(vdd)}, VDDQ ${volt(vddq)}${vpp === 1800 ? '' : `, VPP ${volt(vpp)}`}${vmc === 1100 ? '' : `, VMC ${volt(vmc)}`}`);
    higher.push(vdd > 1100 || vddq > 1100, vpp > 1800 && 'VPP');
    marked.unshift(...[['VDD', vdd, 1100], ['VDDQ', vddq, 1100], ['VPP', vpp, 1800]].filter(([, mv, usual]) => mv > usual).map(([k, mv]) => `${k} ${volt(mv)}`));
  }
  const got = onCard(now, ofp.check), said = got.lines.map(whole);
  if (said.join('\n') !== want.join('\n')) fail(name, `\n  the page says ${said.join(' | ')}\n  the file says ${want.join(' | ')}`);
  const bold = got.lines.flatMap(l => l.volts).filter(([, up]) => up).map(([words]) => words);
  if (bold.join() !== marked.join()) fail(name, `marked as higher: ${bold}, and it should be ${marked}`);
  const standard = [higher.includes(true) && '1.10 V', higher.includes('VPP') && 'VPP 1.80 V'].filter(Boolean).join(', ');
  if (got.standard !== (standard && `Standard DDR5: ${standard}`)) fail(name, `the standard is ${got.standard}`);
  lines += want.length;
}

/* ---- 5. ---- */
for (const [name, [text, want]] of Object.entries(attacks())) {
  const now = write(text, base);
  if (!now) { fail(name, 'is refused'); continue; }
  nothingHides(name, now);
  const said = onCard(now, ofp.check).lines.map(whole);
  if (said.join('\n') !== want.join('\n')) fail(name, `\n  the page says ${said.join(' | ') || 'nothing'}\n  the bytes say ${want.join(' | ')}`);
  lines += want.length;
}
const ask = text => { const a = ofp.write(new TextEncoder().encode(text), base), index = new Index(text); return { ...a, index, says: a.ok ? '' : whyNot(a, text, index) }; };
const forbiddenFiles = Object.entries(refusedFiles(text => write(text, base).card));
for (const [name, [text, want]] of forbiddenFiles) {
  const a = ask(text);
  if (a.ok || a.kind !== want.kind || a.line !== want.line || !want.says.test(a.says)) fail(name, `\n  the page says ${a.kind}, line ${a.line}: ${a.says}\n  and it should be ${want.kind}, line ${want.line}: ${want.says}`);
}

/* ---- 6. ---- */
/** The table of section 3.5: { bytes, reason, when } for each row. `reason` is what the sentence must say. */
const rows = spec.slice(spec.indexOf('### 3.5')).split('### 3.6')[0].split('\n').filter(r => /^\| \d/.test(r)).map(r => {
  const [, bytes, what, when] = r.split('|').map(s => s.trim());
  return {
    bytes: bytes.split(',').flatMap(s => { const [from, to = from] = s.split('–').map(Number); return Array.from({ length: to - from + 1 }, (_, i) => from + i); }),
    reason: [/checksum/, /user profile/, /voltage/, /clock/, /letters/].find(w => w.test(what)),
    when: when === 'always' ? () => true : /doesn't ask for EXPO/.test(when) ? now => !now.expo : /doesn't write profile 2 in EXPO/.test(when) ? now => !now.second : fail('SPEC.md, section 3.5:', when),
  };
});
if (rows.length !== 6) fail(`section 3.5 has ${rows.length} rows`);
/** True for every accepted file: a voltage stands only where a whole profile stands, and no other XMP profile hides in EXPO.
    The lines above the board rely on it. */
function nothingHides(name, { card }) {
  const starts = (at, letters) => letters.every((c, i) => card[at + i] === c), xmp = starts(640, [0x0C, 0x4A, 0x30]), expo = starts(832, [69, 88, 80, 79]);
  if (card[643] & 4) fail(name, 'byte 643 says that XMP has a profile 3');
  for (const [at, clock, there, volts] of [[704, 709, xmp, [0, 1, 2, 4]], [768, 773, xmp, [0, 1, 2, 4]], [842, 846, expo, [0, 1, 2]], [882, 886, expo, [0, 1, 2]]]) {
    if (volts.some(i => card[at + i]) && !(there && (card[clock] || card[clock + 1]))) fail(name, `a voltage at ${at}, but no profile`);
  }
  if (!expo && card.subarray(832, 960).some(b => b)) fail(name, 'bytes 832 to 959 hold something without EXPO');
  if (!card[882] && [896, 897, 898, 900].some(b => card[b])) fail(name, 'a voltage at 896, but no second EXPO profile');
  for (const at of [832, 896]) if (card.subarray(at, at + 62).some(b => b) && crc(card.subarray(at, at + 62)) === card[at + 62] + 256 * card[at + 63]) fail(name, `a right XMP profile at ${at}`);
}
const kit = 'name = "KIT"\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250\n', skip = '[profile.expo]\nskip = true\n';
const shapes = {
  'two profiles': [all, { expo: true, second: true }],
  'one profile': [`ofp = "0.1"\n[[profile]]\n${kit}`, { expo: true, second: false }],
  'only XMP': [`ofp = "0.1"\nformats = "xmp"\n[[profile]]\n${kit}[[profile]]\n${kit}`, { expo: false, second: false }],
  'only EXPO': [`ofp = "0.1"\nformats = "expo"\n[[profile]]\n${kit}[[profile]]\n${kit}`, { expo: true, second: true }],
  'the second one not in EXPO': [`ofp = "0.1"\n[[profile]]\n${kit}[[profile]]\n${kit}${skip}`, { expo: true, second: false }],
  'the first one not in EXPO': [`ofp = "0.1"\n[[profile]]\n${kit}${skip}[[profile]]\n${kit}`, { expo: true, second: true }],
};
let tried = 0, carried = 0;
const shapeCards = {};
// Every byte of an [[unknown]] is checked by itself, so one byte at a time shows everything that a file can do.
for (const [shape, [text, has]] of Object.entries(shapes)) for (let b = 640; b < 960; b++) for (const v of b === 643 ? Array(256).keys() : [0, 1, 4, 255]) {
  const name = `[[unknown]] writes ${v} to ${b}, ${shape}`, a = ask(`${text}[[unknown]]\nat = ${b}\nbytes = [${v}]\n`);
  const why = rows.filter(r => r.bytes.includes(b) && r.when(has)).map(r => r.reason);
  if (b === 643 && v & 4) why.push(/XMP profile 3/);
  if (!has.expo && b > 831) why.splice(0, 9, b < 896 ? /XMP profile 3/ : /user profile/); // without EXPO, nothing else is true about them
  tried++;
  // "The tool writes them" must be true for this file, and so must "this file doesn't ask for".
  const really = (shapeCards[shape] ??= write(text, base).card)[b] !== 0, asked = /formats/.test(text) ? RegExp(b < 832 ? 'xmp' : 'expo').test(/formats = "(.*)"/.exec(text)[1]) : true;
  if (/The tool writes them/.test(a.says) && !really) fail(name, `says that the tool writes this byte, but it is 0: ${a.says}`);
  if (/doesn't ask for/.test(a.says) && asked) fail(name, `says that the file doesn't ask for this format: ${a.says}`);
  if (a.ok !== !why.length) fail(name, a.ok ? 'is accepted' : `is refused: ${a.kind}`);
  if (a.ok) nothingHides(name, a);
  else if (a.kind !== 'forbidden' || a.line !== text.split('\n').length || !new RegExp(`[Bb]yte ${b} `).test(a.says) || !why.some(w => w.test(a.says))) fail(name, `gets ${a.kind}, line ${a.line}: ${a.says}`);
}
// Several of them at once can only do something new together with the checksums. So here are files with many bytes, by chance.
let seed = 1, crowds = 0;
const below = n => { seed = seed * 16807 % 2147483647; return seed % n; };
for (let i = 0; i < 6000; i++) {
  const [shape, [head, has]] = Object.entries(shapes)[below(6)];
  let text = head;
  for (let k = 1 + below(3); k > 0; k--) {
    // From a free byte up to the next one that the table forbids, so that most of these files are accepted.
    const at = 640 + below(320), list = [];
    for (let b = at; b < 960 && list.length < 64 && !rows.some(r => r.bytes.includes(b) && r.when(has)); b++) list.push(b === 643 ? below(4) : below(3) ? below(256) : 0);
    if (list.length) text += `[[unknown]]\nat = ${at}\nbytes = [${list.join(', ')}]\n`;
  }
  const a = ask(text);
  if (a.ok) { nothingHides(`${shape}:\n${text}`, a); crowds++; } else if (a.kind !== 'ambiguous') fail(`${shape}:\n${text}`, `is refused: ${a.kind}, line ${a.line}`);
}
// A list of any length at any place, also over the end at 959. Each refused one gets a sentence about a byte of this list.
for (let i = 0; i < 3000; i++) {
  const [shape, [head]] = Object.entries(shapes)[below(6)], at = 640 + below(320), n = 1 + below(64), text = `${head}[[unknown]]\nbytes = [${Array.from({ length: n }, () => below(256)).join(', ')}]\nat = ${at}\n`;
  let a;
  try { a = ask(text); } catch (e) { fail(`${n} bytes at ${at}, ${shape}`, `break the page: ${e.message}`); continue; }
  const byte = Number(/[Bb]yte (\d+) /.exec(a.says)?.[1]);
  if (a.kind === 'forbidden' ? !(byte >= at && byte < Math.min(at + n, 960)) : a.kind === 'value' ? !/stay inside 640 to 959/.test(a.says) : !a.ok && a.kind !== 'ambiguous') fail(`${n} bytes at ${at}, ${shape}`, `get ${a.kind}: ${a.says}`);
}
for (let b = 640; b < 960; b++) {
  const now = write(`${all}[[unknown]]\nat = ${b}\nbytes = [${full.card[b] ^ 1}]\n`, base), want = names[b - 640], f = FIELD_AT[b - 640];
  if (!now) continue;
  const a = aboutByte(b, now), open = ['Unused', 'Unknown'].includes(want);
  if (open ? a.value !== 'Unknown' : a.value !== want && !(['Name', 'EXPO', 'Revision'].includes(want) && a.value.startsWith(want))) fail(`byte ${b} from [[unknown]] is ${want}, and the page says ${a.value}`);
  if (/Nobody has explained/.test(a.text) !== open || !/\[\[unknown\]\]/.test(a.text)) fail(`byte ${b} from [[unknown]], ${want}: ${a.text}`);
  if (!open && f.key && !a.text.includes(f.key)) fail(`byte ${b} from [[unknown]]: no word about ${f.key} in: ${a.text}`);
  // Its neighbour can be the other half of one number, and other numbers can be calculated from it.
  for (const g of FIELD_AT) if (g.kind === 'value') for (let i = 0; i < g.len; i++) {
    const n = aboutByte(g.at + i, now), sum = / = ([\d,]+) ps\.$/.exec(n.text), raw = now.card[g.at] + (g.len === 2 ? 256 * now.card[g.at + 1] : 0);
    if (sum && Number(sum[1].replaceAll(',', '')) !== raw) fail(`[[unknown]] writes byte ${b}, and byte ${g.at + i} says: ${n.text} But the card holds ${raw}.`);
  }
  // A line speaks about both formats at once only if they agree. So one format at a time shows more.
  for (const format of ['xmp', 'expo']) {
    const text = `${all.replace('ofp = "0.1"\n', `ofp = "0.1"\nformats = "${format}"\n`)}[[unknown]]\nat = ${b}\nbytes = [${full.card[b] ^ 1}]\n`, one = write(text, base);
    if (one) lineNumbers(`[[unknown]] writes byte ${b}, only ${format}`, text, one);
  }
  carried++;
}
/* ---- 7. ---- */
const refused = {
  '= 3': /key is missing/, 'cl =': /value is missing/, 'cl = 0x1FFFFFFFFF': /too large/, 'cl = 99999999999': /too large/, 'cl = 0x': /0 to 9 and A to F/,
  'name = 5': /in quotes/, 'name = [1]': /in quotes/, 'name = "ABCDEFGHIJKLMNOPQ"': /up to 16 characters/, "name = 'KIT'": /double quotes/, 'fine = True': /small letters/,
  'cl = "38"': /without quotes/, 'cl = 37': /even number/, 'vdd_mv = 1.25': /whole numbers/, 'cl = 38 39': /isn't a whole number/, 'cl : 38': /equals sign/,
  'cl = 0X20': /small x/, 'cl = 0XFFFFFFFFFF': /small x/, '- cl = 38': /A key/, 'c l = 38': /A key/, 'cl.x = 3': /A key/, 'c-l = 38': /A key/, 'cl_list = [32, 36,]': /last number/,
};
for (const [line, want] of Object.entries(refused)) {
  const text = `ofp = "0.1"\n[[profile]]\n${line}\nspeed = 6000\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100\n`, answer = ofp.write(new TextEncoder().encode(text), base);
  const said = answer.ok ? 'nothing, the line is accepted' : whyNot(answer, text, new Index(text));
  if (!want.test(said)) fail(`the line ${line} gets: ${said}`);
}
const text256 = ask(`${all}[[unknown]]\nat = 763\nbytes = [256]\n`);
if (!/0 to 255/.test(text256.says) || /checksum|voltage/.test(text256.says)) fail(`a byte of 256 gets: ${text256.says}`);
// The module and the page must know the same kinds. A new one without a name would get the sentence of another.
for (const [, kind, n] of read('rust/src/error.rs').split('enum ErrorKind')[1].matchAll(/^ {4}([A-Z]\w+) = (\d+),$/gm)) if (!KINDS[n]) fail(`the module can refuse with ${kind}, ${n}, and the page has no name for it`);
/* Another tras_ps "almost always helps". So do what the sentence says, and see. */
const suite = readdirSync(new URL('suite/refuse/', root)).filter(f => f.endsWith('.toml')).map(f => [f, readFileSync(new URL('suite/refuse/' + f, root))]).filter(([, b]) => Buffer.from(b.toString()).equals(b)).map(([f, b]) => [f, b.toString()]);
let helped = 0;
for (const [name, text] of [...suite, ...forbiddenFiles.map(([name, [text]]) => [name, text])]) {
  const a = ask(text);
  if (a.ok) { fail(name, 'is accepted'); continue; }
  if (a.kind !== 'ambiguous') continue;
  if (a.line || /wrong line|mistake|error|fix|must/i.test(a.says)) fail(name, `sounds like somebody's fault: ${a.says}`);
  const [, ps] = /tras_ps = (\d+)\.$/.exec(a.says) ?? [], at = text.split('\n'), n = (/of profile (\d) almost/.exec(a.says)?.[1] ?? 1) - 1, p = a.index.profiles[n];
  if (p.expo.tras_ps) at[p.expo.tras_ps.line - 1] = `tras_ps = ${ps}`;
  else if (p.tables.expo) at.splice(p.tables.expo, 0, `tras_ps = ${ps}`);
  else { // a new [profile.expo], in front of the next table that isn't part of this profile
    const next = a.index.lines.findIndex((l, i) => i > p.line && l?.table && !l.key && l.table !== '[profile.xmp]');
    at.splice(next < 0 ? at.length : next - 1, 0, '[profile.expo]', `tras_ps = ${ps}`);
  }
  const again = ask(at.join('\n'));
  if (!again.ok) fail(name, `is still refused after the advice "${a.says}": ${again.kind}, line ${again.line}`); else helped++;
}
if (helped < 13) fail(`only ${helped} files for the advice about tras_ps`);

/* ---- 8. ---- */
const cards = { 41: /holds XMP profile 3\./, 42: /holds XMP profile 3\./, 43: /something in bytes 896 to 959/, 44: /XMP user profile/, 45: /832 to 959, but no EXPO profile/, 46: /640 to 831, but no XMP profile/,
  47: /640 to 831, but no XMP profile/, 48: /EXPO and also XMP profile 3/, 49: /EXPO and also an XMP user profile/, 50: /EXPO and also XMP profile 3/, 51: /EXPO and also an XMP user profile/ };
for (const [n, want] of Object.entries(cards)) {
  const f = readdirSync(new URL('suite/read/', root)).find(f => f.startsWith(`refuse-${n}-`)), card = hex('suite/read/' + f), a = ofp.read(card), says = a.ok ? 'nothing, the card is read' : whyNotCard(a, card, ofp.check);
  if (!want.test(says) || /damaged/.test(says)) fail(f, `gets: ${says}`);
}
const old = base.slice(); old[2] = 0x0C; seal(old); // DDR4
if (!/hexadecimal 12/.test(whyNotCard({ kind: 'card' }, old, ofp.check))) fail(whyNotCard({ kind: 'card' }, old, ofp.check));

console.log(`320 names and places, ${numbers} numbers, ${copies} copied bytes, ${carried} bytes from [[unknown]], ${tried} tries to write one, ${crowds} files with many, ${lines} lines about a profile, ${Object.keys(refused).length} refused lines, ${helped} pieces of advice, ${Object.keys(cards).length} refused cards, ${bad} wrong sentences`);
process.exit(bad ? 1 : 0);
