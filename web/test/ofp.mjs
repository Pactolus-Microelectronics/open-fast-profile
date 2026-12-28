/* The playground's WebAssembly as a command line tool, for the suite:

     python suite/run.py -- node web/test/ofp.mjs

   It hands the raw bytes of each file to the module, so a file that isn't UTF-8 or
   a card with a wrong length is refused by the module and not by JavaScript. */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { load } from '../ofp.js';
import { hasUserProfileBehind } from '../explain.js';

const refuse = why => { console.error(why); process.exit(2); };
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, e => refuse(e.message)); // a file that can't be read or written
const ofp = await load(readFileSync(new URL('../dist/ofp.wasm', import.meta.url)));
const [command, ...paths] = process.argv.slice(2);
/** The same file, also under another name. A file that isn't there is no other file. */
const same = (a, b) => { const [x, y] = [a, b].map(p => statSync(p, { bigint: true, throwIfNoEntry: false })); return !!x && !!y && x.dev === y.dev && x.ino === y.ino; };
if (paths.slice(0, -1).some(p => same(p, paths.at(-1)))) refuse(`refused: ${paths.at(-1)} is also an input`);
let answer, out;
if (command === 'write' && paths.length === 3) {
  answer = ofp.write(readFileSync(paths[0]), readFileSync(paths[1]));
  out = paths[2];
} else if (command === 'read' && paths.length === 2) {
  answer = ofp.read(readFileSync(paths[0]));
  out = paths[1];
} else refuse('ofp.mjs write FILE CARD_IN CARD_OUT\nofp.mjs read CARD_IN FILE_OUT');
if (!answer.ok) refuse(`refused: ${answer.kind}, line ${answer.line}`);
writeFileSync(out, answer.card ?? answer.text);
if (command === 'read' && hasUserProfileBehind(readFileSync(paths[0]), ofp.check)) console.error("bytes 960 to 1023 of this card hold an XMP user profile. The file doesn't show it");
