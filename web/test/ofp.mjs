/* The playground's WebAssembly as a command line tool, for the suite:

     python suite/run.py -- node web/test/ofp.mjs

   It hands the raw bytes of each file to the module, so a file that isn't UTF-8 or
   a card with a wrong length is refused by the module and not by JavaScript. */
import { readFileSync, writeFileSync } from 'node:fs';
import { load } from '../ofp.js';

const refuse = why => { console.error(why); process.exit(2); };
const ofp = await load(readFileSync(new URL('../dist/ofp.wasm', import.meta.url)));
const [command, ...paths] = process.argv.slice(2);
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
