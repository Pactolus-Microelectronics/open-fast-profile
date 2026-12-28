/* The page. It draws what the WebAssembly module answers, and decides nothing about a file.

   Three things are shown at any time:
     base   the card that the file is written on
     good   the last file that worked, with its bytes
     sel    what the reader points at: a line, a byte or an origin
   The field shows a stand-in for every hidden character. fileText() is the real file, and
   area.value is only for positions and for painting; see hidden.js.
   Text from files and links only ever goes into textContent and value. */

import { load } from './ofp.js';
import { AREA, FIELD_AT, Index, KEYS, step } from './fields.js';
import { aboutByte, aboutLine, onCard, ORIGIN_NAMES, whyNot, whyNotCard, whyNothing } from './explain.js';
import { hiddenIn, RUNS, spelled, StandIns } from './hidden.js';
import { fromHash, lineCount, LINK_BYTES, TEXT_LINES, toHash } from './link.js';
import { drawNet, drawSilk } from './traces.js';

const TEXT_BYTES = 65_536;
const $ = id => document.getElementById(id);
const area = $('file'), mirror = $('mirror');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const make = (tag, cls, ...inside) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...inside); return e; };
const hex = b => b.toString(16).toUpperCase().padStart(2, '0');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const encode = text => new TextEncoder().encode(text);
const signs = new StandIns(), fileText = () => signs.read(area.value);

let ofp, start, base, good = null, wrong = null, now = new Index(''), sel = { line: 1 };
/* What the page knows about the file in the field. A stranger's file with one change is both `mine` and `foreign`.
   `link` is the part of the address that holds this very file, or nothing. */
const FRESH = { mine: false, foreign: false, unsaved: false, link: '' };
let about = FRESH;
/** Files that aren't in the field now, the last one first: the reader's own ones, and one from a link. Only the reader takes one back. */
const shelf = [];
/** How the page calls a file. A stranger's file never becomes "yours", also not after an edit. */
const whose = what => what.foreign ? 'The file from the link' : what.mine ? 'Your file' : 'The example';

/* ---- the board: 320 cells that stay, only their content changes ---- */

const PARTS = [
  { grid: 'xmp', name: 'Header', at: 640, len: 64 }, { grid: 'xmp', name: 'Profile 1', at: 704, len: 64 }, { grid: 'xmp', name: 'Profile 2', at: 768, len: 64 },
  { grid: 'expo', name: 'Header', at: 832, len: 10 }, { grid: 'expo', name: 'Profile 1', at: 842, len: 40 }, { grid: 'expo', name: 'Profile 2', at: 882, len: 40 }, { grid: 'expo', name: 'End', at: 922, len: 38 },
];
const cells = Array.from({ length: 320 }, (_, i) => {
  const c = make('span', 'cell');
  c.setAttribute('role', 'gridcell');
  c.dataset.at = AREA + i;
  c.dataset.field = FIELD_AT[i].at;
  c.tabIndex = i === 0 || i === 192 ? 0 : -1;
  return c;
});
let rows = [];
function layRows() {
  const style = getComputedStyle($('main')), wide = parseInt(style.getPropertyValue('--cols'));
  // On a phone the buttons stand above the file. They really move, so the Tab key follows the eye.
  const phone = style.getPropertyValue('--mode').trim() === 'phone', above = $('tools').nextElementSibling === $('sheet');
  if (phone !== above) {
    $('sheet')[phone ? 'before' : 'after']($('tools'));
    if (phone) $('link').after($('savecard'), $('why')); else { $('top').append($('why'), $('savecard')); $('top').after($('facts')); $('intro').after($('foreign')); }
  }
  if (phone) placeFacts();
  if (rows.wide === wide) return;
  const focused = document.activeElement;
  rows = Object.assign([], { wide });
  for (const id of ['xmp', 'expo']) {
    const grid = make('div', 'grid');
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', id === 'xmp' ? 'XMP, bytes 640 to 831' : 'EXPO, bytes 832 to 959');
    for (const part of PARTS.filter(p => p.grid === id)) {
      const label = make('p', 'label', make('b', '', part.name), make('span', '', `${part.at} to ${part.at + part.len - 1}`));
      label.setAttribute('aria-hidden', 'true');
      const body = make('div', 'part', label);
      body.setAttribute('role', 'rowgroup');
      body.setAttribute('aria-label', part.name);
      for (let at = part.at; at < part.at + part.len; at += wide) {
        const mine = cells.slice(at - AREA, Math.min(at + wide, part.at + part.len) - AREA);
        const row = make('div', 'row', ...mine);
        row.setAttribute('role', 'row');
        row.dataset.at = at;
        rows.push({ grid: id, part: part.at, cells: mine });
        body.append(row);
      }
      grid.append(body);
    }
    $(id).querySelector('.grid')?.remove();
    $(id).append(grid);
  }
  if (focused?.classList.contains('cell')) focused.focus();
}
/** On a phone the words at the top fill half of the screen. A stranger's file then comes with the warning and the voltages first. */
function placeFacts() {
  const after = about.foreign ? $('title') : $('intro');
  if (after.nextElementSibling !== $('foreign') || $('foreign').nextElementSibling !== $('facts')) after.after($('foreign'), $('facts'));
}
/** Next to each other in a row, in the same field, of the same origin: one pad. */
const joined = (a, b) => !!a && !!b && FIELD_AT[a.dataset.at - AREA] === FIELD_AT[b.dataset.at - AREA] && a.dataset.o === b.dataset.o && FIELD_AT[a.dataset.at - AREA].len > 1;

function paintBytes(flash) {
  const changed = [];
  cells.forEach((c, i) => {
    const byte = AREA + i, text = good ? hex(good.card[byte]) : '··', origin = good ? good.origins[i] : 0;
    if (c.textContent !== text) { c.textContent = text; changed.push(byte); }
    c.dataset.o = origin;
    const a = good && aboutByte(byte, good);
    c.setAttribute('aria-label', a ? [...new Set([`Byte ${byte}`, text, a.value, a.number, a.from, wrong && 'old'])].filter(Boolean).join(', ') : `Byte ${byte}, empty`);
  });
  for (const r of rows) r.cells.forEach((c, i) => {
    c.classList.toggle('on-left', joined(r.cells[i - 1], c));
    c.classList.toggle('on-right', joined(c, r.cells[i + 1]));
  });
  if (flash && !still.matches) for (const b of changed) cells[b - AREA].animate([{ transform: 'scale(1.5)' }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1)' });
  return changed;
}

const LEGEND = [
  [1, 'Worked out from values in the file.'],
  [2, 'Copied from the public part of the card, bytes 0 to 639. A file for other modules should state these values itself.'],
  [3, 'The file doesn\'t state these bytes. A rule of the specification gives them, or works them out from other values, as with tfaw_ps.'],
  [4, 'The letters by which a motherboard finds each format, and the revision of EXPO, which a file can change.'],
  [6, 'Four checksums of 16 bits. If a block gets damaged, its checksum almost never fits. They don\'t say that the settings are good.'],
  [0, 'These bytes are 0 here. The specification leaves most of them empty. A file can fill the others, for example with cl_list, boost or the finer timings.'],
  [5, 'Nobody has explained these bytes in public, or the file writes them itself with [[unknown]]. The page doesn\'t hide them, so that somebody can explain them.'],
];
const keys = LEGEND.map(([origin]) => {
  const b = make('button', '', make('i', '', origin === 5 ? '?' : ''), make('span', '', ORIGIN_NAMES[origin]), make('b'));
  b.type = 'button';
  b.dataset.o = origin;
  b.onclick = () => select(sel.origin === origin ? { line: caretLine() } : { origin });
  return b;
});
$('legend').append(...keys);

/* ---- the file: a textarea for writing, and behind it the same text, painted ---- */

/* Each part takes all that it can, and what is left always fits the next part. So the pattern
   never tries a second way, however long the line is. The flag s matters: without it, `.` stops
   at U+2028, the end of the line is never reached, and every way is tried. */
const TOKENS = /^([ \t]*)(?:(\[[^#]*)|([^=#"]*)(=)?([^#"]*(?:"[^"]*"?)?[^#]*))?(#.*)?$/s;
function paintLine(el, raw) {
  const [, blank = '', table, key, eq, value, comment] = TOKENS.exec(raw) ?? [null, raw];
  const text = make('span', 'text', blank);
  for (const [cls, part] of [['table', table], ['key', key], ['eq', eq], ['value', value], ['comment', comment]]) {
    if (!part) continue;
    // Every hidden character gets its box. With thousands in one line, one box around all of it says enough.
    const bits = part.split(RUNS);
    text.append(bits.length > 4000 ? make('span', cls + ' odd', part) : make('span', cls, ...bits.map((bit, i) => i % 2 ? make('span', 'odd', bit) : bit)));
  }
  // Whatever the pattern missed is still shown: the painted text must equal the text.
  if (text.textContent !== raw) text.replaceChildren(raw);
  el.replaceChildren(text);
  el.raw = raw;
}
function paintFile(lines) {
  while (mirror.children.length > lines.length) mirror.lastElementChild.remove();
  while (mirror.children.length < lines.length) { const el = make('div', 'ln'); el.dataset.n = mirror.children.length + 1; mirror.append(el); }
  lines.forEach((raw, i) => { const el = mirror.children[i]; if (el.raw !== raw) paintLine(el, raw); });
}
function caretLine() {
  let line = 1;
  for (let i = area.value.indexOf('\n'); i !== -1 && i < area.selectionStart; i = area.value.indexOf('\n', i + 1)) line++;
  return line;
}

/** The text or the card has changed: ask the module again, and draw everything. */
function update(flash = false) {
  const text = fileText(), bytes = encode(text);
  const long = bytes.length > TEXT_BYTES || lineCount(text) > TEXT_LINES;
  $('page').classList.toggle('plain', long);
  if (long) {
    mirror.replaceChildren();
    now = new Index('');
    wrong = { line: 0, message: 'This text is too long. The page takes up to 64 KB and 2,000 lines.' };
  } else {
    const answer = ofp.write(bytes, base.card);
    now = new Index(text);
    wrong = answer.ok ? null : { line: answer.line, message: whyNot(answer, text, now), chance: answer.kind === 'ambiguous' };
    if (answer.ok) good = { text, index: now, card: answer.card, origins: answer.origins };
    paintFile(area.value.split('\n'));
  }
  const changed = paintBytes(flash);
  paintState();
  glance();
  paintSelection(flash ? changed : []);
}

function paintState() {
  const board = $('board'), at = wrong?.line ? ` Fix line ${wrong.line}` : '';
  board.classList.toggle('old', !!wrong && !!good);
  board.classList.toggle('none', !good);
  $('state').replaceChildren(...!wrong ? [`Written on ${base.name}`]
    : good ? [make('b', '', 'Old bytes'), ` They belong to the last file that worked.${at && at + ' to renew them.'}`]
      : [make('b', '', 'No bytes yet'), at ? `${at}, and both formats appear.` : '']);
  // The example card isn't a card of any module, so nobody gets it as a file.
  // A description counts for a screen reader even while it is hidden. So each one is there only while it is true.
  $('why').hidden = base !== start.base;
  $('savecard').setAttribute('aria-describedby', base === start.base ? 'why' : 'volts');
  $('savecard').disabled = !!wrong || base === start.base;
  $('foreign').hidden = !about.foreign;
  area.setAttribute('aria-describedby', about.foreign ? 'foreign hint' : 'hint');
  $('undo').hidden = !shelf.length;
  $('undo').textContent = shelf[0]?.about.foreign ? 'Back to the link\'s file' : about.mine && !about.foreign ? 'My other file' : 'Back to my file';
  // A long file can hide a value far below. These lines come from the bytes, so nothing can hide there.
  // So the box never goes away, and says it when there are no bytes.
  if (getComputedStyle($('main')).getPropertyValue('--mode').trim() === 'phone') placeFacts();
  paintFacts();
  for (const b of keys) {
    const n = good ? good.origins.reduce((sum, o) => sum + (o == b.dataset.o), 0) : 0;
    b.lastElementChild.textContent = n;
    b.disabled = !n;
  }
  area.setAttribute('aria-invalid', !!wrong);
  // Said a moment later, so that a screen reader doesn't speak at every key.
  clearTimeout(paintState.timer);
  const words = wrong ? (wrong.line ? `Line ${wrong.line}: ` : '') + wrong.message : '';
  if (words !== paintState.last) paintState.timer = setTimeout(() => { $('live').textContent = words || (paintState.last ? 'The file works again.' : ''); paintState.last = words; }, 700);
}

/* ---- the voltages: no card is saved before they were on the screen ---- */

/* What stands above the board now, and which parts of it nobody has had in front of them yet. Other bytes make every
   part new, also if the old bytes come back later. So it never matters how a file got here. */
let facts = { of: '', unseen: new Set() }, asked = -Infinity;
function paintFacts() {
  const { lines, standard } = good ? onCard(good, ofp.check, base.card) : { lines: [] }, of = `${good?.card} ${JSON.stringify(lines)}`;
  if (of !== facts.of) {
    const list = lines.map(({ side, words, volts, lost }) => make('li', volts.length || lost ? `${side} look` : side, make('span', lost ? 'higher' : '', words), ...volts.flatMap(([volt, higher], i) => [' ', make('span', higher ? 'volt higher' : 'volt', volt + (volts[i + 1] ? ',' : ''))])));
    const all = make('ul', '', ...list);
    all.id = 'volts'; // Save card is read out with this list. The box around it has a label, which would be read instead.
    $('facts').replaceChildren(...good ? [all] : [], ...good && !standard ? [] : [make('p', '', standard ?? 'No bytes yet, so there is no voltage to show.')]);
    facts = { of, unseen: new Set($('facts').querySelectorAll('.look span')) };
  }
  $('facts').querySelector('b')?.remove();
  if (good && wrong) $('facts').prepend(make('b', '', 'Old bytes'));
}
/** Can this be read now? It must be inside the window, and inside what two fingers or a keyboard leave of it, with nothing on top. */
function inSight(part) {
  const { offsetLeft: x0, offsetTop: y0, width, height } = visualViewport, boxes = [...part.getClientRects()];
  return !!boxes.length && boxes.every(b => b.left > x0 - 1 && b.top > y0 - 1 && b.right < x0 + width + 1 && b.bottom < y0 + height + 1
    && [b.left + 2, (b.left + b.right) / 2, b.right - 2].every(x => [b.top + 2, b.bottom - 2].every(y => $('facts').contains(document.elementFromPoint(x, y)))));
}
const look = () => { for (const part of facts.unseen) if (inSight(part)) facts.unseen.delete(part); };
/** Only what stands still for a moment counts as seen, and not what flies past. */
function glance() {
  clearTimeout(glance.timer);
  glance.timer = setTimeout(() => requestAnimationFrame(look), 300);
}
for (const on of [window, visualViewport]) for (const kind of ['scroll', 'resize']) on.addEventListener(kind, glance, { passive: true });
/** Brings the unseen lines to the screen, with the reason above it. The next press then goes on from there, so a
    small screen only takes more presses. If nothing helps, the browser itself asks, and nothing can cover that. */
function askToLook() {
  const words = 'Look at these voltages first. Then press Save card again.', [first] = facts.unseen, why = make('li', 'both ask', words);
  $('facts').querySelector('.ask')?.remove();
  first.closest('li').before(why);
  $('facts').scrollIntoView({ block: 'nearest' });
  if (![why, ...facts.unseen].every(inSight)) why.scrollIntoView({ block: 'start' }); // as many as fit, below the reason
  if (!inSight(first)) return confirm(`This screen can't show all voltages. The new card holds:\n\n${[...$('facts').querySelectorAll('li:not(.ask)')].map(l => l.textContent).join('\n')}\n\nSave it?`);
  say(words, { quiet: true });
  clearTimeout(tell.timer);
  $('told').textContent = $('facts').textContent; // the same lines for a screen reader
  asked = performance.now();
  glance();
  return false;
}

/* ---- pointing at things ---- */

function select(next) {
  sel = next;
  paintSelection([]);
}
function paintSelection(changed) {
  // While the file is wrong, its lines and the old bytes don't belong together.
  let bytes = [], lines = [];
  if (sel.line) { lines = [sel.line]; if (good && !wrong) bytes = good.index.bytesOf(sel.line); }
  else if (sel.byte) { bytes = [sel.byte]; if (good && !wrong) lines = good.index.linesOf(sel.byte); }
  else if (good) bytes = cells.filter(c => c.dataset.o == sel.origin).map(c => +c.dataset.at);
  const lit = new Set(bytes), whole = sel.byte ? FIELD_AT[sel.byte - AREA] : null;
  for (const c of cells) {
    const at = +c.dataset.at;
    c.classList.toggle('lit', lit.has(at) || !!whole && whole.len === 2 && FIELD_AT[at - AREA] === whole);
    c.setAttribute('aria-selected', at === sel.byte);
  }
  $('board').classList.toggle('some', sel.origin !== undefined);
  for (const b of keys) b.setAttribute('aria-pressed', sel.origin == b.dataset.o);
  [...mirror.children].forEach((el, i) => {
    el.classList.toggle('on', lines[0] === i + 1);
    el.classList.toggle('also', lines.indexOf(i + 1) > 0);
    el.classList.toggle('wrong', wrong?.line === i + 1);
  });
  readout(bytes);
  // The panel at the bottom has a new height now. What has the focus must not end up behind it.
  document.documentElement.style.scrollPaddingBottom = `${$('readout').offsetHeight + 6}px`;
  const focused = document.activeElement;
  if (focused !== area && $('main').contains(focused) && !$('readout').contains(focused)) focused.scrollIntoView({ block: 'nearest' });
  tell();
  placeNudge();
  placeNote();
  trace = { lines: wrong ? [] : lines, changed: new Set(changed) };
  draw(true);
}

function readout(bytes) {
  $('readout').dataset.kind = sel.line ? 'line' : 'byte';
  const big = $('big'), words = $('words'), go = (text, f) => { const b = make('button', 'go', text); b.type = 'button'; b.onclick = f; return b; };
  if (sel.byte && good) {
    const a = aboutByte(sel.byte, good), pad = make('span', 'cell', a.hex);
    pad.dataset.o = a.origin;
    big.replaceChildren(pad, make('span', '', a.title));
    const more = make('p', 'more');
    if (!wrong) for (const l of a.lines.slice(0, 3)) more.append(go(`Line ${l}: ${lineText(l)}`, () => toLine(l)));
    // A mistake at a line has its message there. One without a line has it only in this panel.
    if (wrong && !wrong.line) more.append(go('Why these bytes are old', () => toLine(1)));
    if (a.twin) more.append(go(a.twin.same ? `Same value in ${a.twin.format}, byte ${a.twin.at}` : `Another value in ${a.twin.format}, byte ${a.twin.at}`, () => toByte(a.twin.at)));
    words.replaceChildren(
      make('p', 'main', make('b', '', a.value), a.number ? ` ${a.number}` : ''),
      make('p', '', `${a.text} `, make('span', 'where', `${a.from === a.value ? '' : `${a.from}. `}${a.where}.`)), more);
  } else if (sel.origin !== undefined) {
    const pad = make('span', 'cell', sel.origin === 5 ? '?' : '');
    pad.dataset.o = sel.origin;
    big.replaceChildren(pad, make('span', '', plural(bytes.length, 'byte')));
    const more = make('p', 'more');
    if (sel.origin === 5) for (const run of runs(bytes).slice(0, 6)) more.append(go(run.length > 1 ? `Bytes ${run[0]} to ${run.at(-1)}` : `Byte ${run[0]}`, () => toByte(run[0])));
    words.replaceChildren(make('p', 'main', make('b', '', ORIGIN_NAMES[sel.origin])), make('p', '', LEGEND.find(l => l[0] === sel.origin)[1]), more);
  } else {
    big.replaceChildren(make('span', '', `Line ${sel.line}`));
    if (wrong) {
      words.replaceChildren(make('p', 'main', make('b', '', wrong.chance ? 'This file needs one small change' : !wrong.line ? 'This text needs a fix' : wrong.line === sel.line ? 'This line needs a fix' : `Line ${wrong.line} needs a fix`)), make('p', '', wrong.message, good ? make('span', 'where', ' Both formats still show the last file that worked.') : ''));
      return;
    }
    const fields = [...new Set(bytes.map(b => FIELD_AT[b - AREA]))], more = make('p', 'more'), count = f => fields.filter(x => x.format === f).length;
    if (fields.length > 5) more.append(`It reaches ${[count('xmp') && plural(count('xmp'), 'place') + ' in XMP', count('expo') && plural(count('expo'), 'place') + ' in EXPO'].filter(Boolean).join(' and ')}. The checksums follow.`);
    else for (const f of fields) {
      const mine = bytes.filter(b => FIELD_AT[b - AREA] === f);
      more.append(go(`${f.block.format} ${mine.length > 1 ? `${mine[0]}–${mine.at(-1)}` : mine[0]}: ${mine.slice(0, 4).map(b => hex(good.card[b])).join(' ')}${mine.length > 4 ? ' …' : ''}`, () => toByte(mine[0])));
    }
    const said = aboutLine(sel.line, good, realLine(sel.line), fields);
    if (!fields.length) more.append(whyNothing(sel.line, now));
    words.replaceChildren(make('p', 'main', make('b', '', lineText(sel.line) || (realLine(sel.line).trim() ? 'A comment' : 'Empty line'))), make('p', '', said + hiddenNote(sel.line)), more);
  }
}
/** Reads the sentence in the panel to a screen reader, a moment later. The name and the value of
    a byte are in its label, and a mistake has its own message, so only the rest is said here. */
function tell() {
  clearTimeout(tell.timer);
  if (document.activeElement === document.body) return;
  const words = sel.line && wrong ? '' : $('words').children[1]?.textContent ?? '';
  if ($('told').textContent !== words) tell.timer = setTimeout(() => { $('told').textContent = words; }, 500);
}
const realLine = n => signs.read(area.value.split('\n')[n - 1] ?? '');
/** A line of a right file for the panel and its buttons. A comment or a note can say anything, for example that a file
    is certified, and it must not look like a sentence of this page. So only the key and its value stand there. */
function lineText(n) {
  const raw = realLine(n), { table, key } = now.lines[n] ?? {}, comment = TOKENS.exec(raw)?.[6] ?? '';
  const t = table === '[evidence]' && key ? key : spelled(raw.slice(0, raw.length - comment.length).slice(0, 200)).trim();
  return t.length > 46 ? t.slice(0, 45) + '…' : t;
}
/** A sentence with the names of the hidden characters in a line, or nothing. */
function hiddenNote(line) {
  const all = hiddenIn(realLine(line)), names = [...new Set(all)];
  return all.length ? ` This line holds ${plural(all.length, 'hidden character')}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and others' : ''}.` : '';
}
const runs = bytes => bytes.reduce((all, b) => { const last = all.at(-1); if (last?.at(-1) === b - 1) last.push(b); else all.push([b]); return all; }, []);

function toByte(byte) {
  cells[byte - AREA].focus();
  cells[byte - AREA].scrollIntoView({ block: 'nearest' });
}
/** Puts the cursor on the value of a line, and marks the value if it is meant to be replaced. */
function putCursor(line, mark) {
  const lines = area.value.split('\n'), raw = lines[line - 1] ?? '', from = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  const comment = TOKENS.exec(raw)?.[6] ?? '', end = from + raw.slice(0, raw.length - comment.length).trimEnd().length, eq = raw.indexOf('=');
  area.setSelectionRange(mark && eq >= 0 ? Math.min(end, from + eq + 2) : end, end);
}
function toLine(line) {
  area.focus();
  putCursor(line, true);
  select({ line });
  mirror.children[line - 1]?.scrollIntoView({ block: 'nearest' });
}

/* ---- the two buttons, and the message at a wrong line ---- */

function placeNudge() {
  const el = mirror.children[sel.line - 1], here = now.lines[sel.line], ok = el && here?.key in KEYS && step(here.key, here.value, true) !== null;
  $('nudge').hidden = !ok;
  if (!ok) return;
  $('nudge').style.top = `${el.offsetTop}px`;
  const flag = KEYS[here.key].flag;
  $('less').hidden = flag;
  $('more').textContent = flag ? '⇄' : '+';
  $('less').setAttribute('aria-label', `${here.key} lower`);
  $('more').setAttribute('aria-label', flag ? `Switch ${here.key}` : `${here.key} higher`);
}
function nudge(up) {
  const { key, value } = now.lines[sel.line] ?? {}, next = key && step(key, value, up);
  if (!next || next === value) return;
  const from = area.value.split('\n').slice(0, sel.line - 1).reduce((n, l) => n + l.length + 1, 0), at = area.value.indexOf(value, area.value.indexOf('=', from));
  area.setRangeText(next, at, at + value.length, 'preserve');
  edited();
}
$('less').onclick = () => nudge(false);
$('more').onclick = () => nudge(true);

function placeNote() {
  const note = $('note'), el = wrong && mirror.children[wrong.line - 1];
  note.hidden = !el;
  if (!el) return;
  note.textContent = wrong.message;
  // Beside the line if there is room, so that it covers no other line; if not, below it.
  const page = $('page').getBoundingClientRect(), right = i => { const t = mirror.children[i]?.firstElementChild; return t ? t.getBoundingClientRect().right - page.left : 0; };
  const left = Math.max(right(wrong.line - 1), right(wrong.line), right(wrong.line + 1)) + 22, end = sel.line === wrong.line && !$('nudge').hidden ? $('nudge').offsetLeft - 8 : page.width - 4, room = end - left;
  const beside = room > 120 && el.offsetHeight < 40;
  note.classList.toggle('below', !beside);
  note.style.left = beside ? `${left}px` : '';
  note.style.maxWidth = beside ? `${room}px` : '';
  note.style.top = `${beside ? el.offsetTop : el.offsetTop + el.offsetHeight}px`;
}

/* ---- the copper between a line and its bytes, see traces.js ---- */

let trace = { lines: [], changed: new Set() }, waiting = 0;
function draw(pulse = false) {
  draw.pulse ||= pulse;
  waiting ||= requestAnimationFrame(() => {
    waiting = 0;
    if (!rows.length) return; // the fonts can be ready before the board is
    const view = { main: $('main'), board: $('board'), sheet: $('sheet'), nudge: $('nudge'), mirror, cells, rows };
    drawSilk($('silk'), view);
    drawNet($('net'), view, draw.pulse ? trace : { ...trace, changed: new Set() }, still.matches);
    draw.pulse = false;
  });
}
const layout = new ResizeObserver(() => { const before = rows.wide; layRows(); if (before !== rows.wide && ofp) paintBytes(false); placeNudge(); placeNote(); draw(); });
layout.observe($('main'));
layout.observe($('sheet'));
$('sheet').addEventListener('scroll', () => draw(), { passive: true });
document.fonts.ready.then(() => { placeNote(); draw(); });

/* ---- keyboard and mouse ---- */

for (const c of cells) c.addEventListener('focus', () => {
  const at = +c.dataset.at, first = at < 832 ? 0 : 192;
  for (const other of cells.slice(first, first ? 320 : 192)) other.tabIndex = other === c ? 0 : -1;
  if (sel.byte !== at) { select({ byte: at }); if (!wrong) reveal(good?.index.linesOf(at)[0]); }
});
/** In a long file, the line of a chosen byte may be out of sight. The paper then moves, and nothing else. */
function reveal(line) {
  const el = mirror.children[line - 1], sheet = $('sheet');
  if (!el || sheet.scrollHeight <= sheet.clientHeight) return;
  const top = el.offsetTop - sheet.scrollTop;
  if (top < 0 || top + el.offsetHeight > sheet.clientHeight) sheet.scrollTop = el.offsetTop - sheet.clientHeight / 2;
}
$('grids').addEventListener('keydown', e => {
  const c = e.target.closest?.('.cell');
  if (!c || e.altKey || e.metaKey) return;
  const at = +c.dataset.at, [first, last] = at < 832 ? [640, 831] : [832, 959];
  const mine = rows.filter(r => r.grid === (at < 832 ? 'xmp' : 'expo')), y = mine.findIndex(r => r.cells.includes(c)), x = mine[y].cells.indexOf(c);
  const inRow = r => r && +r.cells[Math.min(x, r.cells.length - 1)].dataset.at, starts = [...new Set(mine.map(r => r.part))];
  const to = {
    ArrowRight: Math.min(at + 1, last), ArrowLeft: Math.max(at - 1, first),
    ArrowDown: inRow(mine[y + 1]) ?? at, ArrowUp: inRow(mine[y - 1]) ?? at,
    Home: e.ctrlKey ? first : +mine[y].cells[0].dataset.at, End: e.ctrlKey ? last : +mine[y].cells.at(-1).dataset.at,
    PageDown: starts.find(s => s > at) ?? last, PageUp: starts.findLast(s => s < at) ?? first,
  }[e.key];
  if (to !== undefined) { e.preventDefault(); toByte(to); }
  else if ((e.key === 'Enter' || e.key === ' ') && good && !wrong) {
    e.preventDefault();
    const [line] = good.index.linesOf(at);
    if (line) toLine(line);
  }
});
document.addEventListener('selectionchange', () => {
  if (document.activeElement !== area || pasting) return;
  const line = caretLine();
  if (sel.line !== line) select({ line });
});
area.addEventListener('focus', () => { if (!sel.line) select({ line: caretLine() }); });

/** The reader changed the text. The address then no longer holds this file, so it goes. */
function edited() {
  about = { ...about, mine: true, unsaved: true, link: '' };
  setAddress();
  $('address').hidden = true;
  const top = $('sheet').getBoundingClientRect().top;
  say('');
  update(true);
  // On a phone the message and the decoded lines stand above the file. They must not move the line under the finger.
  scrollBy(0, $('sheet').getBoundingClientRect().top - top);
  if (!still.matches) for (const b of $('words').querySelectorAll('.go')) b.animate([{ background: '#ffd673', color: '#0b201b' }, {}], { duration: 500, easing: 'ease-out' });
}
function typed() {
  const tidy = signs.tidy(area.value);
  if (tidy !== area.value) { const caret = signs.tidy(area.value.slice(0, area.selectionStart)).length; area.value = tidy; area.setSelectionRange(caret, caret); }
  sel = { line: caretLine() };
  edited();
}
// Not in the middle of a letter that takes several keys, as in Chinese or Japanese, and not in the middle of a paste.
let composing = false, pasting = false;
area.addEventListener('input', e => { if (!e.isComposing && !pasting) typed(); });
area.addEventListener('compositionstart', () => { composing = true; });
area.addEventListener('compositionend', () => { if (composing) { composing = false; typed(); } });
/** Another file comes, maybe in the middle of such a letter. What is typed so far counts, and its end must not reach the new file. */
function settle() {
  if (!composing) return;
  composing = false;
  typed();
  area.blur();
  area.focus({ preventScroll: true });
}
/** Many lines at once. The browser reports every single one, and the page would draw everything each time. Once at the end is enough. */
function insert(text) {
  if (lineCount(text) > TEXT_LINES) return say('This text has more than 2,000 lines, so it is no OFP file. Nothing has changed.', { bad: true });
  pasting = true;
  document.execCommand('insertText', false, signs.show(text));
  pasting = false;
  typed();
}
/* The clipboard always holds the real text. Without a hidden character in it, the browser does all of this itself. */
area.addEventListener('paste', e => {
  const text = e.clipboardData.getData('text/plain').replaceAll('\r\n', '\n');
  if (signs.show(text) !== text) { e.preventDefault(); insert(text); }
});
// The keyboard of a phone can hold a clipboard of its own. Its text comes without a paste. The browser holds back
// the reports until this event is over, so the text goes in after it.
area.addEventListener('beforeinput', e => {
  if (pasting || e.inputType !== 'insertText' || !e.data?.includes('\n')) return;
  e.preventDefault();
  setTimeout(insert, 0, e.data.replaceAll('\r\n', '\n'));
});
for (const kind of ['copy', 'cut', 'dragstart']) area.addEventListener(kind, e => {
  const shown = area.value.slice(area.selectionStart, area.selectionEnd), text = signs.read(shown);
  if (shown === text) return;
  (e.clipboardData ?? e.dataTransfer).setData('text/plain', text);
  if (kind === 'dragstart') return;
  e.preventDefault();
  if (kind === 'cut') document.execCommand('delete');
});

/* ---- open, save, link ---- */

function say(words, more = {}) {
  $('status').textContent = words;
  $('status').classList.toggle('bad', !!more.bad);
  $('status').classList.toggle('unseen', !!more.quiet); // for a screen reader, when the eye already has it
  if (!more.link) $('address').hidden = true;
}
/** The address holds the file on the page, or none. A reload then never brings back another one. */
function setAddress() {
  if (location.hash !== about.link) history.replaceState(null, '', location.pathname + location.search + about.link);
}
const snapshot = () => ({ text: fileText(), base, good, about: { ...about, link: '' } });
/** Before another file comes, this one goes on the shelf, if it isn't there yet. The example can always be had
    again. Of the files that only came with a link, the last one is enough. */
function putAway(where = 'unshift') {
  settle();
  const file = snapshot(), guest = f => f.about.foreign && !f.about.mine;
  if (!about.mine && !about.foreign || shelf.some(f => f.text === file.text && f.base === file.base)) return;
  if (guest(file) && shelf.some(guest)) shelf.splice(shelf.findIndex(guest), 1);
  shelf[where](file);
}
/** Puts another file, and maybe another card, on the page. Without `good` nothing of the old file stays. */
function show({ text, base: other = base, good: last = null, about: what = FRESH }) {
  turn++;
  base = other;
  good = last;
  about = { ...FRESH, ...what };
  setAddress();
  area.value = signs.open(text);
  $('sheet').scrollTop = 0;
  sel = { line: 1 };
  update();
  // The page points at the number that people know best, or at the mistake. The cursor
  // stands there too, so the - and + buttons are the next stop of the Tab key.
  const line = wrong ? wrong.line || 1 : now.profiles[0]?.both.cl?.line ?? 1;
  putCursor(line, false);
  select({ line });
}
/** The last file comes back, and the one on the page goes to the end of the shelf. A stranger's file comes back
    onto the reader's own card, if one is open: that is why somebody opens a card after a link. */
$('undo').onclick = () => {
  const file = shelf.shift(), card = base;
  putAway('push');
  show(file.about.foreign && card !== start.base && card !== file.base ? { ...file, base: card, good: null } : file);
  say(`${whose(about)} is back.`);
  if ($('undo').hidden) $('example').focus(); // a hidden button would lose the reader's place
};
addEventListener('beforeunload', e => { if ([{ about }, ...shelf].some(f => f.about.unsaved)) e.preventDefault(); });
function save(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type })), a = make('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

$('savefile').onclick = () => { save('profile.ofp.toml', fileText(), 'application/toml'); about.unsaved = false; say('Saved profile.ofp.toml.'); };
$('savecard').onclick = () => {
  if (performance.now() - asked < 600) return; // a double click is one press
  paintFacts(); // the lines of exactly the bytes that go to the disk
  look();
  if (facts.unseen.size && !askToLook()) return;
  $('facts').querySelector('.ask')?.remove();
  const name = base.full.replace(/\.[^.]*$/, '') + (about.foreign ? '-from-link.bin' : '-new.bin');
  save(name, good.card, 'application/octet-stream');
  say(`Saved ${brief(name)}, 1,024 bytes. Only bytes 640 to 959 come from this page; the rest is ${base.name}.${about.foreign ? ' The settings came with the link.' : ''}`);
};
$('link').onclick = async () => {
  const hash = toHash(fileText());
  if (!hash) return say(`This file is too long for a link, which takes up to ${LINK_BYTES / 1024} KB and 2,000 lines. Save it and send the file.`, { bad: true });
  const address = $('address'), fromCard = good && !wrong ? good.origins.reduce((n, o) => n + (o === 2), 0) : 0;
  address.value = location.href.split('#')[0] + hash;
  address.hidden = false;
  const own = base !== start.base && fromCard ? ` Your card isn't in it, so ${plural(fromCard, 'byte')} from your card can differ.` : '';
  try {
    await navigator.clipboard.writeText(address.value);
    say(`Link copied. The whole file is inside it, after the #.${own}`, { link: true });
  } catch {
    address.focus();
    address.select();
    say(`Copy this link. The whole file is inside it, after the #.${own}`, { link: true });
  }
};
$('address').onfocus = () => $('address').select();
$('example').onclick = () => { putAway(); show(start); say('This is the example again.'); };
$('open').onclick = () => $('pick').click();
$('pick').onchange = async () => { const [file] = $('pick').files; if (file) await open(file); $('pick').value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => { e.preventDefault(); const file = e.dataTransfer?.files[0]; if (file) await open(file); });

/** Two sticks of one kit often have long names that differ only at the end. So a long name is cut in the middle. */
const brief = name => { const all = [...name]; return all.length > 40 ? all.slice(0, 19).join('') + '…' + all.slice(-20).join('') : name; };
/** Reading takes time. If another file comes before the end of it, that one stays. */
let turn = 0;
/** A card or an OFP file from the reader's computer. A refusal leaves everything as it was. */
async function open(file) {
  if (!ofp) return;
  const mine = ++turn, full = spelled(file.name), name = brief(full);
  if (file.size > TEXT_BYTES) return say(`${name} is too large. A card has exactly 1,024 bytes, and a file has up to 64 KB.`, { bad: true });
  let bytes, text = null;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return mine === turn && say(`The browser couldn't read ${name}.`, { bad: true }); }
  if (mine !== turn) return;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* not a text */ }
  if (!bytes.length) return say(`${name} is empty. Nothing has changed.`, { bad: true });
  // A card always holds bytes that are 0, a text never does. So a text of 1,024 bytes stays a text.
  if (text !== null && !text.includes('\0')) {
    if (lineCount(text) > TEXT_LINES) return say(`${name} has more than 2,000 lines, so it is no OFP file.`, { bad: true });
    if (text.startsWith('\uFEFF')) return say(`${name} starts with a byte order mark. Save it as plain UTF-8, then open it again.`, { bad: true });
    putAway();
    show({ text, about: { mine: true } });
    return say(`Opened ${name}.`);
  }
  const answer = ofp.read(bytes), own = { card: bytes, name, full };
  if (answer.ok) {
    putAway();
    show({ text: new TextDecoder().decode(answer.text), base: own, about: { mine: true } });
    const open = good ? good.origins.reduce((n, o) => n + (o === 5), 0) : 0; // those that every card has, and those in [[unknown]]
    const same = good && !wrong && good.card.every((b, i) => b === bytes[i]);
    return say(same ? `Read ${name}. This file gives the same 320 bytes${open ? `, and ${open} of them ${open === 1 ? "is" : "are"} marked as unknown` : ""}.` : `Read ${name}, but the file doesn't give the same bytes. Please report this.`, { bad: !same });
  }
  // Can a file be written on it? If the example is refused only by chance, another file can.
  const sample = answer.kind === 'noprofile' && ofp.write(encode(start.text), bytes);
  if (sample && (sample.ok || sample.kind === 'ambiguous')) {
    putAway();
    const stays = whose(about);
    // The card is the reader's own from now on, so the example on it is worth keeping. A stranger's file stays a stranger's.
    show({ text: fileText(), base: own, about: { ...about, mine: about.mine || !about.foreign, link: '' } });
    // A profile without a clock counts as absent, but its bytes can still hold a voltage.
    const left = bytes.subarray(640).some(b => b && b !== 255);
    return say(`${name} has no fast profile ${left ? 'that OFP can read, but bytes 640 to 1023 aren\'t empty' : 'yet'}. ${stays} stays${wrong ? '' : ', and is written on this card now'}.`);
  }
  say(`${name}: ${whyNotCard(answer, bytes, ofp.check)} Nothing has changed.`, { bad: true });
}

/** The address has changed, or the page is new. */
function openLink(first) {
  const link = location.hash, found = fromHash(link);
  if (first) show(start);
  if (!found) {
    // Back, out of a link. The reader's own file returns if there is one.
    if (!first && about.link) {
      settle();
      const i = shelf.findIndex(f => f.about.mine && !f.about.foreign), [mine] = i < 0 ? [] : shelf.splice(i, 1);
      show(mine ?? start);
      say(mine ? 'Your file is back.' : 'This is the example again.');
    }
    return;
  }
  const problem = found.problem ?? (found.text ? '' : 'This link holds an empty file.');
  if (problem) { setAddress(); return say(problem + (first ? ' You see the example instead.' : ` ${whose(about)} is still here.`), { bad: true }); }
  // The browser can go back to an earlier link by itself, so only the reader's own work is put away here.
  if (composing || about.mine) putAway();
  // It lands on the reader's own card if there is one. Only then can Save card make use of it.
  show({ text: found.text, about: { foreign: true, link } });
  say('This file came with the link.', { quiet: true });
}
/* ---- start ---- */

/** Says at the top why the page doesn't start. Everything below stays closed, also for a screen reader. */
function stop(...words) {
  $('wait').replaceChildren(...words);
  $('wait').className = 'now';
  $('live').textContent = $('wait').textContent;
  say($('wait').textContent, { bad: true, quiet: true });
}
// Until the tool is here, nothing can be clicked or typed. An address that changes now is read below, when all is ready.
if (top !== self) {
  const out = make('a', '', 'Open the page in a window of its own.');
  Object.assign(out, { href: location.href, target: '_blank', rel: 'noopener' });
  stop('This page doesn\'t work inside another website, because that website could cover a voltage. ', out);
} else try {
  const get = async (name, as) => { const r = await fetch(name); if (!r.ok) throw new Error(`${name}: ${r.status}`); return r[as](); };
  const [wasm, card, text] = await Promise.all([get('ofp.wasm', 'arrayBuffer'), get('card.hex', 'text'), get('example.ofp.toml', 'text')]);
  ofp = await load(wasm);
  start = { text, base: { name: 'the example card', card: Uint8Array.from(card.replace(/^#.*$/gm, '').match(/[0-9A-F]{2}/gi), h => parseInt(h, 16)) } };
  base = start.base;
  layRows();
  openLink(true);
  addEventListener('hashchange', () => openLink(false));
  $('main').inert = false;
  document.documentElement.classList.add('ready');
} catch (e) {
  console.error(e);
  stop('The page couldn\'t start. Please reload it. It needs a browser with WebAssembly, from 2023 or newer.');
}
