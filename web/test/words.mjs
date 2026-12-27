/* Is it true what the page says about a byte?

     node web/test/words.mjs

   1. The name and the position of all 320 bytes come from the tables in SPEC.md, section 4.
      They are read from the document here, and not from fields.js.
   2. The number that the page shows is the number on the card, and its calculation ends there.
   3. "Copied from byte X of the card" is tried out: every byte of the card's public half
      changes once, and exactly the bytes with that sentence must follow. */
import { readFileSync, readdirSync } from 'node:fs';
import { load } from '../ofp.js';
import { aboutByte } from '../explain.js';
import { FIELD_AT, Index } from '../fields.js';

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
put(640, 3, xmpHead['0-2'].replaceAll('`', '')); put(643, 1, 'Which profiles'); put(645, 2, keys(xmpHead['5-6'])[0]); put(647, 3, 'Unexplained'); put(654, 48, 'Name'); put(702, 2, 'Checksum');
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
for (const [name, text] of files) {
  const now = write(text, base);
  if (!now) { fail(name, 'is refused'); continue; }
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
console.log(`320 names and places, ${numbers} numbers, ${copies} copied bytes, ${bad} wrong sentences`);
process.exit(bad ? 1 : 0);
