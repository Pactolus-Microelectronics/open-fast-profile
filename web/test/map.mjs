/* Is the map between lines and bytes true? The WebAssembly module is the judge.

     node web/test/map.mjs

   Takes every file of suite/write and every healthy card of suite/read, changes
   one value at a time, and looks at which bytes move.
   1. A byte that moves must be connected with that line, before or after the change.
   2. A field that is connected with a line must move for at least one change of it.
      `formats` and `skip` are left out of this rule: they switch whole profiles on
      and off, together with bytes that are 0 in both cases. */
import { readFileSync, readdirSync } from 'node:fs';
import { load } from '../ofp.js';
import { AREA, FIELD_AT, Index, KEYS } from '../fields.js';

const suite = new URL('../../suite/', import.meta.url);
const hex = url => Uint8Array.from(readFileSync(url, 'utf8').replace(/^#.*$/gm, '').match(/[0-9A-Fa-f]{2}/g).slice(0, 1024), h => parseInt(h, 16));
const ofp = await load(readFileSync(new URL('../dist/ofp.wasm', import.meta.url)));
const encode = t => new TextEncoder().encode(t), decode = b => new TextDecoder().decode(b);
const files = [];
const base = hex(new URL('card-a.hex', suite));
for (const f of readdirSync(new URL('write/', suite)).filter(f => f.endsWith('.toml'))) files.push([f, readFileSync(new URL('write/' + f, suite), 'utf8'), base]);
for (const f of readdirSync(new URL('read/', suite)).filter(f => !f.startsWith('refuse'))) {
  const card = hex(new URL('read/' + f, suite)), read = ofp.read(card);
  files.push(['read/' + f, decode(read.text), card]);
}

function others(key, value) {
  const k = KEYS[key];
  if (k?.flag) return [value === 'true' ? 'false' : 'true'];
  if (k) {
    const now = Number(value), up = n => now + n * (k.step === 200 ? 1 : k.step === 100 ? 1 : k.step);
    return [up(1), up(-1), up(300), up(-300), k.min, k.max].filter(v => v >= k.min && v <= k.max).map(String);
  }
  return { formats: ['"xmp"', '"expo"', '"xmp+expo"'], name: ['""', '"Z"', '"ZZZZZZZZZZZZZZZZ"'], cl_list: ['[20, 36, 52, 68, 84]', '[98]'], pmic: ['[1, 2]'], pad: ['0', '32'], revision: ['"9.9"'],
    at: ['650', '955'], bytes: ['[1]', '[2, 3]'], by: ['"x"'], note: ['"x"'], source: ['"x"'], date: ['"x"'], kind: ['"card"', '"label"'] }[key] ?? [];
}
let changes = 0, bad = 0;
const fail = (...what) => { bad++; console.log('FAILED', ...what); };
for (const [name, text, card] of files) {
  const before = ofp.write(encode(text), card), map = new Index(text), lines = text.split('\n');
  if (!before.ok) { fail(name, 'is refused'); continue; }
  lines.forEach((raw, i) => {
    const here = map.lines[i + 1];
    if (!here?.key || here.key === 'ofp') return;
    const bytes = map.bytesOf(i + 1), moved = new Set();
    for (const other of others(here.key, here.value)) {
      if (other === here.value) continue;
      const text2 = lines.with(i, raw.replace(here.value, () => other)).join('\n'), after = ofp.write(encode(text2), card);
      if (!after.ok) continue;
      changes++;
      const allowed = new Set([...bytes, ...new Index(text2).bytesOf(i + 1)]);
      for (let b = AREA; b < 960; b++) {
        if (before.card[b] === after.card[b] || FIELD_AT[b - AREA].kind === 'checksum') continue;
        moved.add(FIELD_AT[b - AREA]);
        if (!allowed.has(b)) fail(name, `line ${i + 1}, ${raw} -> ${other}: byte ${b} moved, but the map doesn't connect them`);
      }
    }
    if (moved.size && here.key !== 'formats' && here.key !== 'skip') for (const f of new Set(bytes.map(b => FIELD_AT[b - AREA]))) if (!moved.has(f)) fail(name, `line ${i + 1}, ${raw}: ${f.kind} ${f.key ?? ''} at ${f.at} never moved`);
  });
}
console.log(`${files.length} files, ${changes} changes, ${bad} mistakes in the map`);
process.exit(bad ? 1 : 0);
