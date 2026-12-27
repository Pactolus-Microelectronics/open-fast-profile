/* The browser test of the playground.

     bash web/build.sh
     npm ci --prefix web
     node web/test/browser.mjs            all of it
     node web/test/browser.mjs link       only the cases with "link" in their name

   It uses Edge or Chrome from this computer. ofp.py, the other implementation, says
   which bytes are right, so the page is never compared with itself. */
import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toHash } from '../link.js';
import { browser as launch, serve } from './serve.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url)), folder = mkdtempSync(join(tmpdir(), 'ofp-'));
const file = (name, content) => { const p = join(folder, name); writeFileSync(p, content); return p; };
const hexCard = name => Buffer.from(readFileSync(join(root, name), 'utf8').replace(/^#.*$/gm, '').replace(/\s/g, ''), 'hex');
const example = readFileSync(join(root, 'examples/ddr5-6000-cl38.ofp.toml'), 'utf8'), cardA = hexCard('suite/card-a.hex');
/** What ofp.py makes from a file and a card. */
function python(text, card = cardA) {
  const n = python.n = (python.n ?? 0) + 1, out = join(folder, `out-${n}`);
  execFileSync(process.env.PYTHON ?? 'python', [join(root, 'ofp.py'), 'write', file(`file-${n}`, text), file(`card-${n}`, card), out]);
  return readFileSync(out);
}

const site = await serve(), edge = await launch(), requests = [];
/** Opens windows for one case. Every request and every error of every window is written down. */
const windows = (problems, contexts) => async (hash = '', options = {}) => {
  const context = await edge.newContext({ viewport: { width: 1440, height: 810 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'], ...options });
  contexts.push(context);
  const page = await context.newPage();
  page.on('request', r => requests.push(r.url()));
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('dialog', d => { problems.push(`a dialog: ${d.message()}`); d.dismiss(); });
  await page.goto(site.page + hash);
  await page.waitForSelector('html.ready');
  return page;
};
const text = page => page.inputValue('#file');
const bytes = async page => Buffer.from((await page.locator('#grids .cell').allTextContents()).join(''), 'hex');
const status = page => page.textContent('#status');
const right = async (page, card, what) => assert.equal((await bytes(page)).toString('hex'), card.subarray(640, 960).toString('hex'), what);
/** Puts the cursor behind `after`. */
const cursor = async (page, after) => page.evaluate(end => { const a = document.getElementById('file'); a.focus(); a.setSelectionRange(end, end); }, (await text(page)).indexOf(after) + after.length);
/** Types into the file like a person: puts the cursor behind `after`, removes some letters, types. */
async function type(page, after, remove, words) {
  await cursor(page, after);
  for (let i = 0; i < remove; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type(words);
}
async function choose(page, path) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
  await page.evaluate(() => { document.getElementById('status').textContent = ''; });
  await chooser.setFiles(path);
  await page.waitForFunction(() => document.getElementById('status').textContent);
}
async function download(page, button) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return { name: d.suggestedFilename(), body: readFileSync(await d.path()) };
}

const cases = {
  async 'first load shows the example in both formats'(open) {
    const page = await open();
    assert.equal(await text(page), example);
    await right(page, python(example));
    const counts = (await page.locator('#legend b').allTextContents()).map(Number);
    assert.equal(counts.reduce((a, b) => a + b), 320, 'every byte has an origin');
    assert.match(await page.textContent('#legend [data-o="5"]'), /Unexplained3$/);
    assert.equal(await page.textContent('#state'), 'Written on the example card');
    assert.match(await page.textContent('#safe'), /never touches the memory in your computer, and it sends nothing/);
    assert.ok(await page.locator('#net .copper').count() >= 3, 'copper leads from cl to its bytes');
  },

  async 'an edit changes both formats at once'(open) {
    const page = await open(), before = await bytes(page);
    await type(page, 'cl = 38', 1, '6');
    const after = await bytes(page), now = example.replace('cl = 38', 'cl = 36');
    assert.equal(await text(page), now);
    assert.notEqual(after[717 - 640], before[717 - 640]);
    assert.notEqual(after[848 - 640], before[848 - 640]);
    await right(page, python(now));
    await page.click('#more');
    await right(page, python(example), 'the + button');
    await page.click('#less'); await page.click('#less');
    assert.match(await text(page), /^cl = 34$/m);
    await right(page, python(example.replace('cl = 38', 'cl = 34')), 'the - button');
  },

  async 'a line shows its bytes, and a byte shows its line'(open) {
    const page = await open(), lit = () => page.locator('#grids .cell.lit').evaluateAll(c => c.map(x => +x.dataset.at));
    await cursor(page, 'trp = ');
    await page.waitForFunction(() => document.querySelector('.ln.on')?.dataset.n === '9');
    assert.deepEqual(await lit(), [721, 722, 725, 726, 852, 853, 856, 857], 'trp gives trp_ps and trc_ps, in both formats');
    assert.match(await page.textContent('#words'), /Time to close a row\. XMP and EXPO both store it as 12,654 ps = 12\.654 ns\./);
    await page.click('.cell[data-at="850"]');
    assert.deepEqual(await lit(), [850, 851]);
    assert.equal(await page.getAttribute('.ln.on', 'data-n'), '8');
    const words = await page.textContent('#readout');
    for (const part of ['Byte 850', 'trcd_ps', '12,654 ps = 12.654 ns', '38 ticks × 333 ps = 12,654 ps', 'From the file', 'EXPO profile 1, position 8', 'Same value in XMP, byte 719']) assert.ok(words.includes(part), `${part} in: ${words}`);
    await page.click('.cell[data-at="727"]');
    assert.match(await page.textContent('#readout'), /twr_ps.*30,000 ps = 30 ns.*copied from bytes 40 and 41 of the card/i);
    await page.click('#legend [data-o="5"]');
    assert.deepEqual(await lit(), [647, 648, 649], 'the unexplained bytes');
    await page.click('.cell[data-at="648"]');
    assert.match(await page.textContent('#readout'), /Nobody has explained this byte in public/);
  },

  async 'in a long file, the copper starts inside the paper'(open) {
    const long = example + Array.from({ length: 45 }, (_, i) => `# note ${i}\n`).join('');
    const page = await open(toHash(long)), sheet = await page.locator('#sheet').boundingBox();
    // The drawing is made anew at every change, so look at it and measure it in one step.
    const start = want => page.waitForFunction(([top, bottom]) => { const r = document.querySelector('#net .via')?.getBoundingClientRect(), y = r && (r.top + r.bottom) / 2; return y >= top && y <= bottom; }, want);
    await start([sheet.y + 40, sheet.y + sheet.height]);
    await page.locator('#sheet').evaluate(s => { s.scrollTop = s.scrollHeight; });
    await start([sheet.y, sheet.y + 14]); // at the edge, while its line is out of sight
    await page.click('.cell[data-at="850"]');
    await page.waitForFunction(() => { const l = document.querySelector('.ln.on').getBoundingClientRect(), s = document.getElementById('sheet').getBoundingClientRect(); return l.top >= s.top && l.bottom <= s.bottom; });
  },

  async 'a wrong line says why, and the bytes stay, marked as old'(open) {
    const page = await open(), before = await bytes(page);
    await type(page, 'cl = 38', 1, '7');
    assert.equal(await page.textContent('#note'), 'cl must be an even number from 20 to 98.');
    const [note, line, paper] = [await page.locator('#note').boundingBox(), await page.locator('.ln.wrong').boundingBox(), await page.locator('#paper').boundingBox()];
    assert.ok(Math.abs(note.y - line.y) < 4, 'the message stands at the line');
    assert.ok(note.x + note.width <= paper.width, 'and inside the paper');
    assert.deepEqual(await bytes(page), before);
    assert.match(await page.textContent('#state'), /^Old bytes.*Fix line 7/);
    assert.match(await page.textContent('#readout'), /still show the last file that was right/, 'a phone shows this panel, and not the board');
    assert.ok(await page.isDisabled('#savecard'));
    assert.equal(await page.getAttribute('#file', 'aria-invalid'), 'true');
    await page.waitForFunction(() => document.getElementById('live').textContent.startsWith('Line 7: cl must be'));
    await page.click('#more');
    await right(page, python(example), 'the + button repairs it');
    assert.ok(await page.isHidden('#note'));
    assert.match(await page.textContent('#state'), /^Written on/);
    await type(page, 'tras = 78', 9, '');
    assert.equal(await page.textContent('#note'), 'This profile still needs tras.');
  },

  async 'a share link opens the same file in a new window'(open) {
    const page = await open(), now = example.replace('speed = 6000', 'speed = 6400') + '# Grüße, 你好\n';
    await page.fill('#file', now);
    await page.click('#link');
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Link copied'));
    const link = await page.inputValue('#address');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
    assert.ok(link.startsWith(site.page + '#ofp1.'));
    const other = await open(link.slice(site.page.length));
    assert.equal(await text(other), now);
    await right(other, python(now));
    assert.match(await status(other), /came with the link/);
    await type(other, 'cl = 38', 1, '6');
    assert.equal(new URL(other.url()).hash, '', 'after an edit the address doesn\'t claim to hold this file');
    // A second link in the same window, and the way back.
    await other.evaluate(h => { location.hash = h; }, toHash(example));
    await other.waitForFunction(t => document.getElementById('file').value === t, example);
    await other.click('#undo');
    assert.match(await text(other), /cl = 36/);
  },

  async 'a hostile link stays text'(open, problems) {
    const evil = 'ofp = "0.1" # <img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\n[[<svg onload=pwned=1>]]\n</textarea><iframe src="javascript:pwned=1">\n__proto__ = 1\n[[profile]]\nconstructor = 5\n';
    for (const t of [evil, evil.replace(/\[\[<svg.*\n<.*\n__proto__.*\n/, ''), 'ofp = "0.1"\n[[profile]]\nname = "<b>x</b>"\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1250\n']) {
      const page = await open(toHash(t));
      assert.equal(await text(page), t);
      assert.equal(await page.locator('#mirror').evaluate(m => [...m.children].map(e => e.textContent).join('\n')), t, 'the painted text is the text');
      // Point at every line and at a few bytes, so that every sentence is built once.
      for (const line of t.split('\n').filter(Boolean)) await cursor(page, line);
      for (const at of [643, 654, 717, 848]) await page.click(`.cell[data-at="${at}"]`);
      assert.equal(await page.locator('img, iframe, script:not([src]), b b, main svg svg').count(), 0);
      assert.equal(await page.evaluate(() => window.pwned), undefined);
    }
    const page = await open();
    const guard = await page.evaluate(() => { try { document.getElementById('note').innerHTML = '<b>x</b>'; return 'allowed'; } catch { return 'refused'; } });
    assert.equal(guard, 'refused', 'the browser itself refuses innerHTML');
    // The browser reports the refusal that this case has just provoked. Nothing else is excused.
    problems.splice(0, problems.length, ...problems.filter(p => !/TrustedHTML/.test(p)));
  },

  async 'a damaged link gives a sentence and the example'(open) {
    const good = toHash(example), sentence = { damaged: /This link is damaged/, long: /too long to be an OFP file/, newer: /form that this page doesn't know/ };
    const links = [
      [good.slice(0, -1), 'damaged'], [good.slice(0, -4), 'damaged'], [good.slice(0, 40), 'damaged'], [good.slice(0, 15), 'damaged'], ['#ofp1.', 'damaged'], ['#ofp1.00000000', 'damaged'],
      [good + 'A', 'damaged'], [good.slice(0, 60) + (good[60] === 'x' ? 'y' : 'x') + good.slice(61), 'damaged'], [good + '%00%FF', 'damaged'], [good + '<script>', 'damaged'],
      ['#ofp1.ffffffff.____', 'damaged'], ['#ofp2.' + good.slice(6), 'newer'], ['#ofp1.' + '00000000.' + 'A'.repeat(100_000), 'long'],
    ];
    const card = python(example), same = await open();
    for (const [i, [hash, kind]] of links.entries()) {
      // Every fifth one as the first thing that a new window sees, the others in an open window.
      const page = i % 5 ? same : await open(hash);
      if (page === same) {
        await page.evaluate(h => { document.getElementById('status').textContent = ''; location.hash = h; }, hash);
        await page.waitForFunction(() => document.getElementById('status').textContent);
      }
      assert.match(await status(page), sentence[kind], hash.slice(0, 80));
      assert.match(await status(page), page === same ? /Your file is still here\.$/ : /You see the example instead\.$/);
      assert.equal(await text(page), example);
      await right(page, card);
    }
    const page = await open('#marks');
    assert.equal(await status(page), '', 'an ordinary anchor is no link with a file');
  },

  async 'a very long or strange link never freezes the page'(open) {
    // The page counts its own heartbeat. The clock of the test would also measure the
    // test tool, which needs seconds for an address of 1.5 MB, on an empty page too.
    const slow = async (hash, look) => {
      const page = await open(), pause = await page.evaluate(async h => {
        // With 1.5 MB this line alone keeps the browser busy, on an empty page too. Our code starts after it.
        location.hash = h;
        let last = performance.now(), longest = 0;
        const start = last;
        while (performance.now() - start < 1500) {
          await new Promise(r => setTimeout(r, 10));
          longest = Math.max(longest, performance.now() - last);
          last = performance.now();
        }
        return longest;
      }, hash);
      assert.ok(pause < 1000, `the page stood still for ${Math.round(pause)} ms`);
      await look(page);
      await page.context().close();
    };
    await slow('#ofp1.00000000.' + 'A'.repeat(1_500_000), async p => assert.match(await status(p), /too long/));
    // The page makes no such link, so this one is made by hand: 16,384 empty lines, with the right checksum.
    await slow('#ofp1.788608aa.' + 'CgoK'.repeat(5_461) + 'Cg', async p => { assert.match(await status(p), /more than 2,000 lines/); assert.equal(await text(p), example); });
    await slow(toHash('a'.repeat(16_384)), async p => assert.match(await p.textContent('#note'), /needs a key|must start/));
    await slow(toHash('ofp = "0.1"\n' + '[['.repeat(8_000)), async p => assert.match(await p.textContent('#note'), /table/));
    await slow(toHash('ofp = "0.1"\n[[profile]]\n' + 'cl = 38\n'.repeat(1_900)), async p => assert.match(await p.textContent('#note'), /already there/));
    assert.equal(toHash('a'.repeat(16_385)), null, 'the page makes no link that it wouldn\'t open');
  },

  async 'a link with a wrong file shows no bytes of another file'(open) {
    const page = await open(toHash('ofp = "0.1"\n[[profile]]\ncl = 37\n'));
    assert.match(await page.textContent('#state'), /^No bytes yet Fix line 3, and both formats appear/);
    assert.equal((await page.locator('#grids .cell').allTextContents()).join('').replaceAll('·', ''), '');
    assert.equal(await page.textContent('#note'), 'cl must be an even number from 20 to 98.');
    assert.ok(await page.isDisabled('#savecard'));
    await page.fill('#file', example);
    await right(page, python(example));
  },

  async 'open and save a card, byte for byte'(open) {
    const page = await open(), other = hexCard('suite/card-b.hex'), written = python(readFileSync(join(root, 'suite/write/12-one-format-differs.ofp.toml'), 'utf8'), other);
    await choose(page, file('my card.bin', written));
    assert.match(await status(page), /^Read my card\.bin\. This file gives the same 320 bytes/);
    assert.equal(await page.textContent('#state'), 'Written on my card.bin', 'the board names the card');
    await right(page, written);
    assert.deepEqual((await download(page, '#savecard')).body, written);
    await page.fill('#file', example);
    const { name, body } = await download(page, '#savecard');
    assert.equal(name, 'my card-new.bin');
    assert.deepEqual(body, python(example, other), 'the saved card is the card that ofp.py writes');
    const saved = await download(page, '#savefile');
    assert.equal(saved.name, 'profile.ofp.toml');
    assert.equal(saved.body.toString(), example);
    await page.click('#link');
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Link copied'));
    assert.match(await status(page), /Your card isn't in it, so 62 bytes from your card will differ/);
  },

  async 'a file that is no healthy card changes nothing'(open) {
    const page = await open(), before = await bytes(page), broken = python(example), base = Buffer.from(cardA), old = Buffer.from(cardA);
    broken[720] ^= 1; base[40] ^= 1; old[2] = 0x0C;
    const tries = [['short.bin', cardA.subarray(0, 1023), /exactly 1,024 bytes. This file has 1,023/], ['long.bin', Buffer.concat([cardA, Buffer.from([0])]), /This file has 1,025/], ['broken.bin', broken, /checksum of XMP profile 1 doesn't fit/],
      ['base.bin', base, /public half/], ['ddr4.bin', old, /isn't the card of a DDR5 module/], ['photo.bin', Buffer.alloc(70_000), /too large/], ['bom.toml', '\uFEFF' + example, /byte order mark/]];
    for (const [name, body, words] of tries) {
      await choose(page, file(name, body));
      assert.match(await status(page), words, name);
      assert.equal(await text(page), example);
      assert.deepEqual(await bytes(page), before);
    }
    await choose(page, file('blank.bin', cardA));
    assert.match(await status(page), /has no fast profile yet\. Your file stays/);
    await right(page, python(example));
    const long = example + '#'.repeat(1024 - Buffer.byteLength(example) - 1) + '\n';
    assert.equal(Buffer.byteLength(long), 1024);
    await choose(page, file('text of 1024 bytes.toml', long));
    assert.equal(await text(page), long, 'a text of 1,024 bytes is a text');
    await page.click('#undo');
    assert.equal(await text(page), example);
  },

  async 'everything works with the keyboard alone'(open) {
    const page = await open(), key = async (k, n = 1) => { for (let i = 0; i < n; i++) await page.keyboard.press(k); };
    const focused = () => page.evaluate(() => { const e = document.activeElement, s = getComputedStyle(e); return { id: e.id || e.dataset.at || e.dataset.o || e.className || e.tagName, ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 }; });
    const order = [];
    for (let i = 0; i < 24; i++) {
      await key('Tab');
      const f = await focused();
      if (f.id === 'BODY') break;
      assert.ok(f.ring, `${f.id} shows its focus`);
      order.push(f.id);
    }
    assert.deepEqual(order.slice(0, 8), ['file', 'less', 'more', 'link', 'open', 'savefile', 'example', 'savecard']);
    assert.deepEqual(order.slice(8, 10), ['640', '832'], 'one stop for each grid');
    assert.ok(order.includes('5'), 'the legend');
    await page.focus('.cell[data-at="640"]');
    const at = async () => (await focused()).id;
    await key('ArrowRight', 3); assert.equal(await at(), '643');
    await key('ArrowDown'); assert.equal(await at(), '659');
    await key('PageDown'); assert.equal(await at(), '704');
    await key('ArrowUp'); assert.equal(await at(), '688');
    await key('End'); assert.equal(await at(), '703');
    await key('Control+End'); assert.equal(await at(), '831');
    await key('ArrowRight'); assert.equal(await at(), '831');
    await key('Control+Home'); assert.equal(await at(), '640');
    await page.focus('.cell[data-at="832"]');
    await key('End'); await key('ArrowDown'); assert.equal(await at(), '851', 'the row below, in the same column');
    await key('ArrowLeft'); await key('Enter');
    assert.equal(await at(), 'file');
    await page.keyboard.type('40');
    assert.match(await text(page), /^trcd = 40$/m, 'Enter goes to the number of the line');
    await key('Tab'); await key('Enter');
    assert.match(await text(page), /^trcd = 39$/m);
    await right(page, python(example.replace('trcd = 38', 'trcd = 39')));
  },

  async 'names and roles for a screen reader'(open) {
    const page = await open();
    assert.equal(await page.locator('[role=grid]').count(), 2);
    assert.equal(await page.locator('[role=row]').count(), 22);
    assert.equal(await page.locator('[role=row] > [role=gridcell]').count(), 320);
    assert.equal(await page.getAttribute('.cell[data-at="719"]', 'aria-label'), 'Byte 719, 6E, trcd_ps, From the file');
    assert.equal(await page.getByRole('textbox', { name: 'OFP file' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'cl higher' }).count(), 1);
    for (const b of await page.getByRole('button').all()) assert.ok((await b.getAttribute('aria-label')) || (await b.textContent()).trim());
    assert.equal(await page.locator('[role=alert]').count(), 1);
  },

  async 'a phone never scrolls sideways'(open) {
    const phone = width => ({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    for (const width of [390, 320]) for (const hash of ['', toHash('ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ncl_list = [28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 50, 52]\nnote_that_is_far_too_long_for_a_phone_and_has_no_space = 1\n')]) {
      const page = await open(hash, phone(width));
      await page.click('#link');
      // The page hides nothing that sticks out, and still every element is looked at.
      const wide = await page.evaluate(w => [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > w + .5 || r.left < -.5) && !e.closest('.unseen'); }).map(e => e.id || e.className?.baseVal || e.className || e.tagName), width);
      assert.deepEqual(wide, [], `${width} pixels`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.context().close();
    }
    const page = await open('', phone(390));
    // The first screen already shows both formats, and they change under the finger.
    const seen = async () => { const b = await page.locator('#readout').boundingBox(); assert.ok(b.y > 300 && b.y + b.height <= 845, 'the panel is on the screen'); return page.locator('#words .go').allTextContents(); };
    assert.deepEqual((await seen()).slice(1), ['XMP 717–718: 6E 31', 'EXPO 848–849: 6E 31']);
    await page.tap('#more');
    assert.deepEqual((await seen()).slice(1), ['XMP 717–718: 08 34', 'EXPO 848–849: 08 34']);
    for (const b of ['#link', '#savecard']) assert.ok((await page.locator(b).boundingBox()).y < 400, `${b} is on the first screen too`);
    assert.deepEqual((await page.locator('#tools > button').allTextContents()), ['Copy link', 'Save card', 'Open', 'Save file', 'Example']);
    await page.tap('.cell[data-at="848"]');
    assert.match(await page.textContent('#readout'), /Byte 848.*taa_ps/s);
    assert.ok((await page.locator('.cell[data-at="848"]').boundingBox()).width >= 24, 'large enough for a finger');
    await page.setViewportSize({ width: 1024, height: 768 }); // turned or made wide, the button goes back to the board
    await page.waitForSelector('#top > #savecard');
  },

  async 'a short screen and forced colours stay readable'(open) {
    for (const viewport of [{ width: 844, height: 390 }, { width: 683, height: 384 }]) {
      const page = await open('', { viewport });
      assert.ok((await page.locator('#readout').boundingBox()).height < viewport.height / 2, 'the panel leaves half of the screen free');
    }
    const page = await open('', { forcedColors: 'active' });
    const paint = at => page.locator(`.cell[data-at="${at}"]`).evaluate(c => { const s = getComputedStyle(c, '::before'); return [s.backgroundColor, s.borderTopStyle, s.borderTopLeftRadius].join(' '); });
    // One byte of each origin: unused, file, card, rule, marker, unexplained, checksum.
    const looks = await Promise.all([644, 717, 645, 704, 640, 647, 766].map(paint));
    assert.equal(new Set(looks).size, 7, `each origin has its own look: ${looks.join(' | ')}`);
  },

  async 'no motion for people who don\'t want it'(open) {
    const page = await open('', { reducedMotion: 'reduce' });
    await page.click('#more');
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  },
};

const start = Date.now(), only = process.argv[2] ?? '', chosen = Object.entries(cases).filter(([n]) => n.includes(only));
// Four cases at a time. The one that measures time runs alone after them, so it measures the page and not the others.
const timed = ([n]) => n.includes('never freezes'), waiting = chosen.filter(c => !timed(c));
let failed = 0, done = 0;
async function worker() {
  for (let next; (next = waiting.shift());) {
    const [name, run] = next, problems = [], contexts = [], since = Date.now();
    try {
      await run(windows(problems, contexts), problems);
      if (problems.length) throw new Error(`the browser complained: ${problems.join(' | ')}`);
      console.log(`ok     ${name} (${((Date.now() - since) / 1000).toFixed(1)} s)`);
    } catch (e) {
      failed++;
      console.log('FAILED', name, '\n      ', e.message);
    }
    done++;
    await Promise.all(contexts.map(c => c.close()));
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
waiting.push(...chosen.filter(timed));
await worker();
// Every request of every window above: only our own files, and never a part of the address behind #.
const foreign = requests.filter(r => !r.startsWith(site.page) && !r.startsWith('blob:')), names = new Set(requests.filter(r => r.startsWith(site.page)).map(r => r.slice(site.page.length).split('#')[0]));
if (foreign.length || !requests.length) { failed++; console.log('FAILED no request leaves the page:', foreign); }
else console.log(`ok     no request leaves the page (${requests.length} requests, all for our own ${names.size} files)`);
done++;
await edge.close();
site.close();
rmSync(folder, { recursive: true, force: true });
console.log(`${done - failed} of ${done} browser cases passed in ${Math.round((Date.now() - start) / 1000)} s`);
process.exit(failed ? 1 : 0);
