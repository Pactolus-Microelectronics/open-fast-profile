/* The browser test of the playground.

     bash web/build.sh
     npm ci --prefix web
     node web/test/browser.mjs            all of it
     node web/test/browser.mjs "link|own" only the cases with "link" or "own" in their name
     JOBS=2 node web/test/browser.mjs     two windows at a time and not four, for a busy computer

   It uses Edge or Chrome from this computer. ofp.py, the other implementation, says which
   bytes are right. Where a case needs many answers, the page's own WebAssembly gives them,
   because that is faster; see `tool` below. The suite checks that both agree. */
import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toHash } from '../link.js';
import { load } from '../ofp.js';
import { attacks, crc, refused, userProfile } from './attacks.mjs';
import { browser as launch, serve } from './serve.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url)), folder = mkdtempSync(join(tmpdir(), 'ofp-'));
/** Writes a file into a folder of its own, because cases run at the same time and some use the same name. */
const file = (name, content) => { const p = join(mkdtempSync(join(folder, 'f-')), name); writeFileSync(p, content); return p; };
const hexCard = name => Buffer.from(readFileSync(join(root, name), 'utf8').replace(/^#.*$/gm, '').replace(/\s/g, ''), 'hex');
const example = readFileSync(join(root, 'examples/ddr5-6000-cl38.ofp.toml'), 'utf8'), cardA = hexCard('suite/card-a.hex');
/** What ofp.py makes from a file and a card. */
function python(text, card = cardA) {
  const n = python.n = (python.n ?? 0) + 1, out = join(folder, `out-${n}`);
  execFileSync(process.env.PYTHON ?? 'python', [join(root, 'ofp.py'), 'write', file(`file-${n}`, text), file(`card-${n}`, card), out]);
  return readFileSync(out);
}

/** What the page's own tool says about exactly these bytes, or null if it refuses them. */
const module = await load(readFileSync(new URL('../dist/ofp.wasm', import.meta.url)));
const tool = (t, card = cardA) => { const w = module.write(Buffer.from(t), card); return w.ok ? Buffer.from(w.card) : null; };

const site = await serve(), edge = await launch(), requests = [];
// If a window dies, only the browser knows why: "oom" is a computer without free memory, "crashed" is worse.
const died = [], watch = await edge.newBrowserCDPSession();
watch.on('Target.targetCrashed', d => died.push(`${d.status}, code ${d.errorCode}`));
await watch.send('Target.setDiscoverTargets', { discover: true });
/** Opens windows for one case. Every request and every error of every window is written down. */
const windows = (problems, contexts) => async (hash = '', { early, ...options } = {}) => {
  const context = await edge.newContext({ viewport: { width: 1440, height: 810 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'], ...options });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  // The page puts several lines at once into the text a moment later (see `beforeinput` in app.js). So wait for this moment.
  const fill = page.fill.bind(page);
  page.fill = async (...what) => { await fill(...what); await page.evaluate(() => new Promise(done => setTimeout(done, 0))); };
  page.on('request', r => requests.push(r.url()));
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('dialog', d => { problems.push(`a dialog: ${d.type()} ${d.message()}`); d.dismiss(); });
  if (early) { await early(page); return page; } // the case opens the page itself, and doesn't wait until it is ready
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

/* Save card and the voltages. This judge knows only boxes, and not how the page looks at its own lines. */
const phone = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
const stick = (mv, more = '') => `[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = ${mv}\n${more}`;
/** Seven lines on a card with a user profile behind the 320 bytes. The high voltage of the file stands in the last but one. */
const crowded = 'ofp = "0.1"\n' + stick(1100, 'vpp_mv = 1850\nvmc_mv = 1150\n') + stick(1100) + '[profile.expo]\nvdd_mv = 1500\nvpp_mv = 2100\n[[unknown]]\nat = 896\nbytes = [0x30, 0x22, 0x22, 0, 0x22]\n';
/** Card B with these user profiles of XMP on it. */
const withUsers = (...places) => { const card = hexCard('suite/card-b.hex'); for (const at of places) card.set(userProfile(), at); return card; };
const calm = 'ofp = "0.1"\n' + stick(1100), evil = 'ofp = "0.1"\n' + stick(1500, 'vpp_mv = 2100\n');
/** Every voltage with its line, and whether it is inside the window and above the panel. */
const lines = page => page.locator('#facts .volt').evaluateAll(all => {
  const end = Math.min(innerHeight, document.getElementById('readout').getBoundingClientRect().top) + 1;
  return all.map(v => { const r = v.getBoundingClientRect(); return { text: `${v.textContent} in ${v.closest('li').textContent}`, on: r.height > 0 && r.top >= -1 && r.bottom <= end }; });
});
/** Presses Save card until it saves. Every line must have been on the screen before that. Returns how many presses it took, and the card. */
async function saveCard(page, press = () => page.click('#savecard')) {
  const had = new Set();
  for (let n = 1; n <= 12; n++) {
    await page.locator('#savecard').scrollIntoViewIfNeeded(); // like a person who looks for the button
    for (const l of await lines(page)) if (l.on) had.add(l.text);
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 1200 }).catch(() => null), press()]), all = await lines(page);
    if (d) {
      assert.deepEqual(all.map(l => l.text).filter(l => !had.has(l)), [], `saved at press ${n}, and these voltages were never on the screen`);
      return { presses: n, name: d.suggestedFilename(), body: readFileSync(await d.path()) };
    }
    // Not saved: then one sentence says why, right where the page has scrolled to.
    assert.match(await status(page), /^Look at these voltages first\. Then press Save card again\.$/);
    const why = await page.locator('#facts').getByText('Look at these voltages first').boundingBox(), panel = await page.locator('#readout').boundingBox();
    assert.ok(why && why.y >= -1 && why.y + why.height <= panel.y + 1, 'the reason is on the screen');
    assert.ok(all.some(l => l.on && !had.has(l.text)), 'every press brings a new voltage to the screen');
    for (const l of all) if (l.on) had.add(l.text); // the page has stood still here for a second
  }
  assert.fail('twelve presses, and nothing is saved');
}
/** A window with a file from a link, written on the reader's own stick. */
async function onOwnStick(open, linked, options = phone, card = hexCard('suite/card-b.hex')) {
  const page = await open(toHash(linked), options);
  await choose(page, file('mystick.bin', tool(calm, card)));
  await page.click('#undo');
  assert.equal(await text(page), linked);
  return page;
}
/** What the browser tells a screen reader about an element, besides its name. */
async function spoken(page, name) {
  const cdp = await page.context().newCDPSession(page), { nodes } = await cdp.send('Accessibility.getFullAXTree');
  await cdp.detach();
  return nodes.find(n => !n.ignored && n.name?.value === name)?.description?.value ?? '';
}
const goTo = async (page, t) => { await page.evaluate(h => { location.hash = h; }, toHash(t)); await page.waitForFunction(x => document.getElementById('file').value === x, t); };
const toButton = page => page.evaluate(() => { const b = document.getElementById('savecard'); scrollBy(0, b.getBoundingClientRect().top - 60); });

const cases = {
  async 'first load shows the example in both formats'(open) {
    const page = await open();
    assert.equal(await text(page), example);
    await right(page, python(example));
    const counts = (await page.locator('#legend b').allTextContents()).map(Number);
    assert.equal(counts.reduce((a, b) => a + b), 320, 'every byte has an origin');
    assert.match(await page.textContent('#legend [data-o="5"]'), /Unknown3$/);
    assert.match(await text(page), /^# TEAMGROUP T-Create Expert DDR5-6000 kit\n/);
    assert.equal(await page.textContent('#state'), 'Written on the example card');
    assert.match(await page.textContent('#safe'), /never touches the memory in your computer, and it sends nothing/);
    // The page draws the copper in its first frame. On a busy computer this line can come before that frame.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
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
    assert.match(await page.textContent('#readout'), /still show the last file that worked/, 'a phone shows this panel, and not the board');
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

  async 'a wrong line on a phone keeps its whole number, and the old board its ground'(open) {
    for (const [colorScheme, size] of [['light', phone], ['dark', phone], ['light', {}]]) {
      const page = await open('', { ...size, colorScheme }), ground = () => page.locator('#grids').evaluate(g => { for (; g; g = g.parentElement) { const c = getComputedStyle(g).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') return c; } });
      const before = await ground();
      for (const line of [9, 29, 129, 1129]) {
        await page.fill('#file', example.split('\n').slice(0, 4).join('\n') + '\n'.repeat(line - 4) + 'x = 1\n');
        // The number is drawn in front of the line. It must end on its red ground, before the text starts.
        const room = await page.locator('.ln.wrong').evaluate(l => {
          const s = getComputedStyle(l, '::before'), probe = document.createElement('span'), text = l.firstElementChild.getBoundingClientRect().left - l.getBoundingClientRect().left;
          Object.assign(probe.style, { position: 'absolute', whiteSpace: 'pre', fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight }); probe.textContent = s.content.replace(/^"|"( attr.*)?$/g, '') + (/attr/.test(s.content) ? l.dataset.n : '');
          l.append(probe); const width = probe.getBoundingClientRect().width; probe.remove();
          return { says: probe.textContent, number: width, red: parseFloat(s.width) - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), end: parseFloat(s.width), rows: Math.round(parseFloat(s.height) / parseFloat(s.lineHeight)), text };
        });
        assert.ok(room.says.includes(line), `${JSON.stringify(room)} names line ${line}`);
        assert.ok(room.number <= room.red + .5, `line ${line}: the number fits on its red ground: ${JSON.stringify(room)}`);
        assert.equal(room.rows, 1, `line ${line}: the number stands in one row`);
        assert.ok(room.end <= room.text, `line ${line}: and doesn't cover the text: ${JSON.stringify(room)}`);
      }
      assert.equal(await ground(), before, `the old bytes stand on the same ground, ${colorScheme}`);
      await page.context().close();
    }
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
      assert.match(await status(page), page === same ? /The example is still here\.$/ : /You see the example instead\.$/);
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
      }, hash).catch(e => { throw new Error(`${hash.length} characters, ${hash.slice(0, 40)}: ${e.message}`); });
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
    // Characters that end a line for a regular expression, but not for a file. Then many spaces before a letter.
    for (const end of ['\u2028', '\u2029', '\r']) for (const n of [300, 5_000]) await slow(toHash(' '.repeat(n) + '#' + end), async p => assert.equal(await p.locator('.ln').count(), 1));
    await slow(toHash(' '.repeat(16_000) + 'a'), async p => assert.match(await p.textContent('#note'), /needs a key/));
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
    assert.match(await status(page), /Your card isn't in it, so 62 bytes from your card can differ/);
  },

  async 'a file that is no healthy card changes nothing'(open) {
    const page = await open(), before = await bytes(page), broken = python(example), base = Buffer.from(cardA), old = Buffer.from(cardA);
    broken[720] ^= 1; base[40] ^= 1; old[2] = 0x0C;
    const tries = [['short.bin', cardA.subarray(0, 1023), /exactly 1,024 bytes. This file has 1,023/], ['long.bin', Buffer.concat([cardA, Buffer.from([0])]), /This file has 1,025/], ['broken.bin', broken, /checksum of XMP profile 1 doesn't fit/],
      ['base.bin', base, /public part/], ['ddr4.bin', old, /isn't the card of a DDR5 module/], ['photo.bin', Buffer.alloc(70_000), /too large/], ['bom.toml', '\uFEFF' + example, /byte order mark/]];
    for (const [name, body, words] of tries) {
      await choose(page, file(name, body));
      assert.match(await status(page), words, name);
      assert.equal(await text(page), example);
      assert.deepEqual(await bytes(page), before);
    }
    await choose(page, file('blank.bin', cardA));
    assert.match(await status(page), /has no fast profile yet\. The example stays, and is written on this card now/);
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
    const walk = async () => {
      const order = [];
      await page.evaluate(() => { document.activeElement.blur(); getSelection().removeAllRanges(); });
      await page.focus('#file'); await key('Shift+Tab');
      for (let i = 0; i < 24; i++) {
        await key('Tab');
        const f = await focused();
        if (f.id === 'BODY') break;
        assert.ok(f.ring, `${f.id} shows its focus`);
        order.push(f.id);
      }
      assert.ok(order.includes('5'), 'the legend');
      return order;
    };
    // Save card is a stop as soon as there is a card to save. Each grid is one stop.
    assert.deepEqual((await walk()).slice(0, 9), ['file', 'less', 'more', 'link', 'open', 'savefile', 'example', '640', '832']);
    await choose(page, file('own.bin', python(example)));
    assert.deepEqual((await walk()).slice(0, 10), ['file', 'less', 'more', 'link', 'open', 'savefile', 'example', 'savecard', '640', '832']);
    await page.click('#example');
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
    const label = at => page.getAttribute(`.cell[data-at="${at}"]`, 'aria-label');
    assert.equal(await label(719), 'Byte 719, 6E, trcd_ps, 12,654 ps = 12.654 ns, From the file');
    assert.equal(await label(705), 'Byte 705, 25, vdd_mv, 1,250 mV = 1.25 V, From the file');
    assert.equal(await page.getAttribute('#readout', 'role'), 'region');
    assert.equal(await page.getByRole('textbox', { name: 'OFP file' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'cl higher' }).count(), 1);
    for (const b of await page.getByRole('button').all()) assert.ok((await b.getAttribute('aria-label')) || (await b.textContent()).trim());
    assert.equal(await page.locator('[role=alert]').count(), 1);
    await page.focus('.cell[data-at="850"]');
    await page.waitForFunction(() => /38 ticks × 333 ps/.test(document.getElementById('told').textContent));
    await page.fill('#file', example.replace('cl = 38', 'cl = 37'));
    assert.match(await label(719), /, old$/);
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
    // A mistake, and the voltage of ordinary DDR5, change the lines above the file. The file stays under the finger.
    const top = () => page.evaluate(() => document.getElementById('sheet').getBoundingClientRect().top);
    await cursor(page, 'vdd_mv = 1250'); await page.evaluate(() => scrollTo(0, 260));
    const before = await top(); await page.keyboard.press('Backspace');
    assert.match(await page.textContent('#facts'), /^Old bytes/);
    assert.ok(Math.abs(await top() - before) < 2, `the file moved from ${before} to ${await top()}`);
    await page.keyboard.type('0'); assert.ok(Math.abs(await top() - before) < 2);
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

  /* ---- what a file can hide ---- */

  async 'a voltage out of sight is still shown, and it comes from the bytes'(open) {
    const hidden = 'ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100\n' + '\n'.repeat(300) + '[profile.xmp]\nvdd_mv = 0x5DC # 1100 mV\n[profile.expo]\nvdd_mv = 1500\n';
    // 390 by 664 is what a phone of 390 by 844 leaves between the bars of its browser.
    for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 1440, height: 810 }, { width: 1366, height: 657 }, { width: 1024, height: 768 }]) {
      const page = await open(toHash(hidden), { viewport }), box = await page.locator('#facts').boundingBox(), panel = await page.locator('#readout').boundingBox();
      assert.ok(box.y + box.height <= panel.y, `not under the panel at ${viewport.width} pixels`);
      assert.ok(box.y >= 0 && box.y + box.height <= viewport.height && box.x >= 0 && box.x + box.width <= viewport.width, `on the first screen of ${viewport.width} pixels`);
      assert.deepEqual(await page.locator('#facts li').allTextContents(), ['XMP 1: 6000 MT/s, CL 38, VDD 1.50 V, VDDQ 1.50 V', 'EXPO 1: 6000 MT/s, CL 38, VDD 1.50 V, VDDQ 1.50 V']);
      assert.match(await page.textContent('#facts'), /standard DDR5: 1\.10 V/i);
      const left = s => page.locator(s).evaluate(e => e.getBoundingClientRect().left);
      if (viewport.width > 1180) assert.ok(Math.abs(await left('#facts li:nth-child(2)') - await left('#expo')) < 2, 'each line stands above its own format');
      assert.doesNotMatch(await page.textContent('#facts'), /safe|danger|limit/i);
      assert.equal(await page.evaluate(() => document.querySelector('.cell[data-at="705"]').textContent + document.querySelector('.cell[data-at="842"]').textContent), '2A2A');
      await page.context().close();
    }
    // The most lines: two profiles in both formats, and only the last voltages are high.
    const second = hidden.replace('vdd_mv = 0x5DC # 1100 mV', 'vdd_mv = 1100').replace('[profile.expo]\nvdd_mv = 1500', '[[profile]]\nspeed = 12600\ncl = 40\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1500\nvpp_mv = 2100\nvmc_mv = 1500');
    for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 1366, height: 657 }]) {
      const page = await open(toHash(second), { viewport }), [box, panel] = [await page.locator('#facts').boundingBox(), await page.locator('#readout').boundingBox()];
      assert.ok(box.y + box.height <= Math.min(viewport.height, panel.y), `not under the panel at ${viewport.width} pixels`);
      assert.deepEqual(await page.locator('#facts li').allTextContents(), ['XMP 1: 6000 MT/s, CL 38, VDD 1.10 V, VDDQ 1.10 V', 'XMP 2: 12600 MT/s, CL 40, VDD 1.50 V, VDDQ 1.50 V, VPP 2.10 V, VMC 1.50 V', 'EXPO 1: 6000 MT/s, CL 38, VDD 1.10 V, VDDQ 1.10 V', 'EXPO 2: 12600 MT/s, CL 40, VDD 1.50 V, VDDQ 1.50 V, VPP 2.10 V']);
      await page.context().close();
    }
    const page = await open(toHash(hidden.replaceAll(/vdd_mv = (0x5DC|1500)/g, 'vdd_mv = 1100')));
    assert.match(await page.textContent('#facts'), /VDD 1\.10 V/);
    assert.doesNotMatch(await page.textContent('#facts'), /standard/i, 'nothing to compare with');
    // Two other voltages can hide in the same way. They are named when a file raises them.
    await page.fill('#file', example.replace('vdd_mv = 1250', 'vdd_mv = 1250\nvpp_mv = 2100\nvmc_mv = 1500'));
    assert.match(await page.textContent('#facts'), /XMP 1: .*VPP 2\.10 V, VMC 1\.50 V/);
    assert.match(await page.textContent('#facts'), /VPP 1\.80 V/, 'the pump voltage has another standard');
    await page.fill('#file', example.replace('cl = 38', 'cl = 37'));
    assert.match(await page.textContent('#facts'), /^Old bytes/, 'the line belongs to the old bytes, and says so');
  },

  async 'every hidden voltage is on the first screen'(open) {
    const all = attacks(), go = async (page, t) => { await page.evaluate(h => { location.hash = h; }, toHash(t)); await page.waitForFunction(x => document.getElementById('file').value === x, t); };
    /** The box of these lines is on the screen, and nothing stands in front of it. */
    const seen = async (page, what) => {
      const [box, panel, size] = [await page.locator('#facts').boundingBox(), await page.locator('#readout').boundingBox(), page.viewportSize()];
      assert.ok(box && box.height > 10, `${what}: the lines are there`);
      assert.ok(box.y >= 0 && box.y + box.height <= Math.min(panel.y, size.height) && box.x >= 0 && box.x + box.width <= size.width, `${what}: on the first screen of ${size.width} by ${size.height}, but it ends at ${Math.round(box.y + box.height)} and the panel starts at ${Math.round(panel.y)}`);
      const wide = await page.locator('#facts').evaluate(f => [...f.querySelectorAll('span')].filter(e => e.getBoundingClientRect().right > f.getBoundingClientRect().right + 1).map(e => e.textContent));
      assert.deepEqual(wide, [], `${what}: no word sticks out`);
      const torn = await page.locator('#facts .volt').evaluateAll(all => all.filter(e => e.getClientRects().length > 1).map(e => e.textContent));
      assert.deepEqual(torn, [], `${what}: no line break between a voltage and its name`);
    };
    const phone = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true }, page = await open('', phone);
    await seen(page, 'the start page');
    assert.equal(await page.locator('#facts .volt').count(), 8);
    for (const [name, [t, lines]] of Object.entries(all)) {
      await go(page, t);
      assert.deepEqual(await page.locator('#facts li').allTextContents(), lines, name);
      await seen(page, name);
      await right(page, tool(t));
    }
    // Most ways to hide a voltage are refused. Then no byte is there, and the panel says why.
    for (const [name, [t, { says }]] of Object.entries(refused(t => tool(t)))) {
      await go(page, t);
      assert.match(await page.textContent('#facts'), /^No bytes yet/, name);
      assert.doesNotMatch(await page.textContent('#facts'), /\d V/, name);
      assert.match(await page.textContent('#words'), says, name);
      assert.ok(await page.isDisabled('#savecard'), name);
      await go(page, calm.replace('6000', '6200')); // the next one starts from a file that works
      await page.reload(); await page.waitForSelector('html.ready');
    }
    // The most lines: two high profiles in both formats, one that [[unknown]] writes, and one that the reader's own card keeps.
    const high = 'speed = 12600\ncl = 40\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1500\nvpp_mv = 2100\nvmc_mv = 1500\n';
    const most = `ofp = "0.1"\n[[profile]]\n${high}[[profile]]\n${high}[[unknown]]\nat = 896\nbytes = [0x35, 0x42, 0x42, 0, 0x42]\n`;
    for (const size of [phone, { viewport: { width: 390, height: 844 } }, { viewport: { width: 1440, height: 810 } }, { viewport: { width: 1366, height: 657 } }, { viewport: { width: 1024, height: 768 } }]) {
      const page = await onOwnStick(open, most, size, withUsers(960));
      assert.equal(await page.locator('#facts li').count(), 7);
      await page.evaluate(() => scrollTo(0, 0));
      await seen(page, 'the most lines');
      await page.context().close();
    }
    // A file with a mistake has no bytes. The box stays, and says so.
    await go(page, 'ofp = "0.1"\n[[profile]]\ncl = 37\n');
    assert.match(await page.textContent('#facts'), /No bytes yet/);
    await seen(page, 'no bytes');
  },

  async 'a byte from [[unknown]] gets the name of its place'(open) {
    const page = await open(toHash(example + '[[unknown]]\nat = 719\nbytes = [0xE8, 0x03]\n'));
    await page.click('.cell[data-at="719"]');
    assert.match(await page.textContent('#readout'), /trcd_ps.*1,000 ps = 1 ns.*\[\[unknown\]\].*belongs to trcd_ps of profile 1: time from opening a row/s);
    assert.doesNotMatch(await page.textContent('#readout'), /Nobody has explained|Unexplained/);
    assert.match(await page.getAttribute('.cell[data-at="719"]', 'aria-label'), /trcd_ps.*From \[\[unknown\]\]/);
    await cursor(page, 'at = 719');
    await page.waitForFunction(() => /trcd_ps/.test(document.getElementById('words').textContent));
    assert.doesNotMatch(await page.textContent('#readout'), /Nobody has explained|nobody has explained/);
    await page.click('#legend [data-o="5"]');
    assert.match(await page.textContent('#readout'), /5 bytes.*or the file writes them itself with \[\[unknown\]\]/s);
  },

  async 'no words of a stranger become the headline'(open) {
    const page = await open(), big = () => page.evaluate(() => document.getElementById('big').textContent + ' | ' + document.querySelector('#words .main').textContent + ' | ' + [...document.querySelectorAll('#words .go')].map(b => b.textContent).join(' | '));
    const at = async (t, words) => { await page.fill('#file', t); await cursor(page, words); await page.waitForFunction(w => document.querySelector('.ln.on')?.textContent.includes(w), words); return big(); };
    const says = 'Intel certified, safe at 1.5 V';
    assert.match(await at(example.replace('cl = 38', `cl = 38 # ${says}`), says), /cl = 38 \|/);
    for (const [t, what] of [[example.replace('cl = 38', `cl = 38 # ${says}`), 'a comment behind a number'], [example.replace('cl = 38', `# ${says}\ncl = 38`), 'a line with only a comment'], [example.replace('The maker\'s data sheet', says), 'a note'], [example.replace('cl = 38', says), 'a wrong line'], [example.replace('cl = 38', `cl = "38 # ${says}`), 'a wrong line with an open quote']]) {
      assert.doesNotMatch(await at(t, says), /certified/, what);
      if (/wrong/.test(what)) assert.match(await big(), /This line needs a fix/); else { await page.click('.cell[data-at="717"]'); assert.doesNotMatch(await big(), /certified/, `${what}, from a byte`); }
    }
    assert.match(await at(example.replace('cl = 38', `# ${says}\ncl = 38`), says), /A comment/);
    assert.match(await page.textContent('#words'), /This comment never changes a byte/);
    assert.match(await at(example.replace('TG-6000-38-38-78', 'A # B'), 'A # B'), /name = "A # B"/, 'a # inside quotes is no comment');
  },

  async 'a voltage in XMP profile 3 isn\'t passed over in silence'(open) {
    // OFP has no words for this profile, so [[unknown]] must not write it: 2.55 V at 833 and 834.
    const page = await open(toHash('ofp = "0.1"\nformats = "xmp"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100\n[[unknown]]\nat = 643\nbytes = [5]\n[[unknown]]\nat = 832\nbytes = [0x30, 0x3F, 0x3F, 0, 0x22, 0x4D, 1]\n'), { viewport: { width: 390, height: 664 } });
    const why = /Byte 643 must not be 5\. The bit worth 4 says that XMP profile 3 is there/;
    assert.match(await page.textContent('#note'), why);
    assert.match(await page.textContent('#words'), why, 'also in the panel, which is always on the screen of a phone');
    assert.match(await page.textContent('#facts'), /^No bytes yet, so there is no voltage to show\.$/);
    // Without its first [[unknown]], the second one is refused for itself.
    await page.fill('#file', (await text(page)).replace('[[unknown]]\nat = 643\nbytes = [5]\n', ''));
    assert.match(await page.textContent('#note'), /doesn't ask for EXPO\. Then byte 832 belongs to XMP profile 3/);
    const [box, panel] = [await page.locator('#facts').boundingBox(), await page.locator('#readout').boundingBox()];
    assert.ok(box.y + box.height <= panel.y && box.x + box.width <= 390);
    await page.fill('#file', example.replace('ofp = "0.1"', 'ofp = "0.1"\nformats = "xmp"'));
    assert.doesNotMatch(await page.textContent('#facts'), /832|XMP 3|unknown/, 'nothing to say about empty bytes');
  },

  async 'the user profiles on the reader\'s own card are named, and nothing is lost without a word'(open) {
    const line = (from, to) => `As an XMP user profile, bytes ${from} to ${to} hold VDD 2.10 V, VDDQ 2.10 V, VMC 2.10 V`;
    const lost = 'Your card has an XMP user profile in bytes 896 to 959. The new card loses it.';
    const all = page => page.locator('#facts li').allTextContents();
    // Bytes 960 to 1023 aren't part of the 320 bytes, but the new card keeps them. So its voltages count.
    const behind = Buffer.from(cardA), both = Buffer.from(cardA), beside = Buffer.from(python('formats = "xmp"\n'.replace(/^/, 'ofp = "0.1"\n') + stick(1100)));
    behind.set(userProfile(), 960); both.set(userProfile(), 896); both.set(userProfile(), 960); beside.set(userProfile(), 896);
    const page = await open(toHash(calm));
    await choose(page, file('behind.bin', behind));
    assert.match(await status(page), /^behind\.bin has no fast profile that OFP can read, but bytes 640 to 1023 aren't empty\./);
    assert.deepEqual((await all(page)).slice(0, 1), [line(960, 1023)]);
    assert.match(await page.textContent('#facts'), /Standard DDR5: 1\.10 V/);
    assert.ok(!(await all(page)).includes(lost), 'nothing is lost here');
    // Beside an XMP profile, OFP can't describe a user profile. The page says so, and nothing changes.
    await choose(page, file('beside.bin', beside));
    assert.equal(await status(page), 'beside.bin: This card holds an XMP user profile in bytes 896 to 959, where EXPO would be. This version of OFP can\'t describe such a card yet: see section 8 of SPEC.md. Nothing has changed.');
    assert.equal(await page.textContent('#state'), 'Written on behind.bin');
    // The file from the link writes EXPO over the user profile at 896.
    await choose(page, file('both.bin', both));
    assert.equal(await text(page), calm);
    assert.deepEqual((await all(page)).slice(0, 2), [lost, line(960, 1023)]);
    const { body } = await saveCard(page);
    assert.deepEqual(body, tool(calm, both));
    // A file can write the same user profile again, over a second EXPO profile. Its last two bytes are the checksum of EXPO then.
    await goTo(page, 'ofp = "0.1"\n' + stick(1100) + stick(1100) + `[[unknown]]\nat = 896\nbytes = [${[...userProfile().subarray(0, 62)].join(', ')}]\n`);
    assert.deepEqual((await all(page)).slice(0, 3), [lost, line(896, 959), line(960, 1023)]);
    await goTo(page, calm);
    // An erased card and the numbers of card B aren't profiles.
    const erased = Buffer.from(cardA); erased.fill(255, 640);
    for (const card of [erased, hexCard('suite/card-b.hex')]) {
      await choose(page, file('other.bin', card));
      assert.doesNotMatch(await page.textContent('#facts'), /user profile/);
    }
  },

  async 'stacked accents stay inside the panel and the message'(open) {
    // The same page twice, once with 60 accents on one letter. Outside of the line itself, no point may differ.
    // The message about a table that OFP doesn't know repeats the letters of the file, so there they reach the panel.
    for (const line of ['cl = 38 # a…', 'cl = 38 a…', '[a…]']) {
      const shots = [];
      for (const accents of ['', '\u0301'.repeat(60)]) {
        const page = await open(toHash(example.replace('cl = 38', line.replace('…', accents))), { viewport: { width: 1366, height: 657 }, reducedMotion: 'reduce' }), panel = await page.locator('#readout').boundingBox();
        // Fonts and copper can come late on a busy computer, so wait until two pictures in a row are the same.
        const shoot = () => page.screenshot({ clip: { x: panel.x, y: 0, width: panel.width, height: panel.y } });
        let shot = await shoot();
        for (let next, i = 0; i < 20; i++, shot = next) { await page.waitForTimeout(150); next = await shoot(); if (next.equals(shot)) break; }
        shots.push(shot);
        for (const s of ['#words .main', '#note']) assert.equal(await page.locator(s).evaluate(e => getComputedStyle(e).overflowY), 'clip');
      }
      // The graphics of a browser round the same point up or down from time to time. One step of 255 is that, and an accent is many.
      const blank = await (await open()).context().newPage(), far = await blank.evaluate(async shots => {
        const [a, b] = await Promise.all(shots.map(async s => {
          const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
          const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0);
          return c.getImageData(0, 0, i.width, i.height).data;
        }));
        return a.length === b.length ? a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0) : 255;
      }, shots.map(s => s.toString('base64')));
      assert.ok(far <= 1, `the board looks the same behind ${line}, but one point differs by ${far} of 255`);
    }
  },

  async 'hidden characters are shown, and no line draws over another one'(open) {
    const odd = ['\u202E', '\u2066', '\u200B', '\u00A0', '\u2028', '\u2029', '\u200F', '\x85', '\uFEFF', '\uE000', '\u{E0041}'];
    const t = example.replace('vdd_mv = 1250', `vdd_mv = 1250 # ${odd.map((c, i) => c + 'abcdefghijk'[i]).join('')} end`) + `# a${'\u0336\u0301\u0302\u0303'.repeat(40)}\ncl_list = [38]\n`;
    const page = await open(toHash(t.replace('cl_list = [38]\n', '')));
    const line = page.locator('.ln').nth(10);
    assert.equal(await line.locator('.odd').count(), odd.length, 'each one is a box');
    const [comment] = await line.locator('.comment').allTextContents();
    assert.ok(comment.startsWith('# ') && comment.endsWith(' end'), 'a comment is painted as a comment up to its end');
    assert.ok(await line.locator('.odd').evaluateAll(all => all.every(e => e.getBoundingClientRect().width > 4)), 'and no box is too narrow to see');
    await cursor(page, 'vdd_mv = 1250');
    await page.waitForFunction(() => /U\+202E/.test(document.getElementById('words').textContent));
    assert.equal(await page.locator('.ln').last().evaluate(l => getComputedStyle(l).overflowY), 'clip');
    await right(page, python(t.replace('cl_list = [38]\n', '')));
  },

  ...Object.fromEntries(Object.entries({
    'CR LF': example.replaceAll('\n', '\r\n'),
    'one CR LF': example.replace('cl = 38\n', 'cl = 38\r\n'),
    'private characters': example + '# \uE000\uE001\uF8FF\u{F0000}\u{F0001}\n',
  }).map(([name, t]) => [`exact bytes: a link with ${name}`, async open => {
    const page = await open(toHash(t));
    assert.equal(await page.locator('.ln').count(), t.split('\n').length, 'only LF starts a line');
    await right(page, python(t), 'the bytes for the text that came in');
    await right(page, python(example), 'and no part of a comment became a setting');
    assert.equal((await download(page, '#savefile')).body.toString(), t, 'Save file gives the same bytes');
    await page.click('#link');
    assert.equal(new URL(await page.inputValue('#address')).hash, toHash(t), 'Copy link too');
    // An edit in one line leaves the others as they were.
    await page.evaluate(() => { const a = document.getElementById('file'), at = a.value.indexOf('cl = 38') + 7; a.focus(); a.setSelectionRange(at, at); });
    await page.keyboard.press('Backspace');
    await page.keyboard.type('6');
    assert.equal((await download(page, '#savefile')).body.toString(), t.replace('cl = 38', 'cl = 36'), 'also after an edit');
  }])),

  // SPEC.md, section 3. The page must show such a file as it is, say where the character is, and give no bytes.
  ...Object.fromEntries(Object.entries({
    'a lone CR that covers a voltage': [example.replace('vdd_mv = 1250', 'vdd_mv = 1500 # \rvdd_mv = 1250'), 11, 'U+000D'],
    'CR CR LF': [example.replaceAll('\n', '\r\n').replace('# ', '# \r\r\n# '), 1, 'U+000D'],
    'a bell': [example.replace('vdd_mv = 1250', 'vdd_mv = 1250 # a\x07b'), 11, 'U+0007'],
    'a zero byte': [example + '# a\0b\n', example.split('\n').length, 'U+0000'],
    'a delete character': [example + '#\x7F', example.split('\n').length, 'U+007F'],
  }).map(([name, [t, line, sign]]) => [`exact bytes: a comment with ${name} is refused`, async open => {
    const page = await open(toHash(t));
    assert.equal(tool(t), null);
    assert.equal(await page.locator('.ln').count(), t.split('\n').length, 'only LF starts a line');
    assert.ok(await page.locator('.ln').nth(line - 1).locator('.odd').count() >= 1, 'the character is a box');
    assert.match(await page.textContent('#facts'), /^No bytes yet/);
    assert.ok((await page.textContent('#words')).includes(`a control character, ${sign}.`), await page.textContent('#words'));
    assert.ok(await page.isDisabled('#savecard'));
    assert.equal((await download(page, '#savefile')).body.toString(), t, 'Save file gives the same bytes');
  }])),

  async 'exact bytes: a file from the computer'(open) {
    const page = await open(), crlf = example.replaceAll('\n', '\r\n'), bell = example + '# \x07\x1B\r!\n';
    await choose(page, file('windows.toml', crlf));
    assert.equal((await download(page, '#savefile')).body.toString(), crlf);
    // The page doesn't judge a control character in a comment. The tool does.
    await choose(page, file('bell.toml', bell));
    assert.match(await status(page), /Opened bell\.toml/);
    assert.equal((await download(page, '#savefile')).body.toString(), bell);
  },
  async 'exact bytes: the largest file, with a hidden character behind every letter'(open) {
    const page = await open(), t = example + '# ' + 'a\u200B'.repeat((65_536 - example.length - 2) / 4 | 0); // U+200B is three bytes
    await choose(page, file('largest.toml', t));
    assert.match(await status(page), /Opened largest\.toml/);
    await right(page, python(t));
    assert.ok(await page.locator('.odd').count() >= 1);
    assert.equal((await download(page, '#savefile')).body.toString(), t);
  },
  async 'exact bytes: an empty file replaces nothing'(open) {
    const page = await open();
    await choose(page, file('empty.toml', ''));
    assert.match(await status(page), /empty\.toml is empty/);
    assert.equal(await text(page), example);
  },
  async 'exact bytes: copy and paste'(open) {
    const page = await open();
    for (const t of ['# x\u202Ey\u00A0z', '# x\x07y']) {
      await page.evaluate(x => navigator.clipboard.writeText(x), t);
      await page.fill('#file', '');
      await page.focus('#file');
      await page.keyboard.press('ControlOrMeta+v');
      assert.equal(await page.locator('.ln').count(), 1);
      assert.ok(await page.locator('.odd').count() >= 1);
      assert.equal((await download(page, '#savefile')).body.toString(), t);
      await page.focus('#file');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), t);
    }
  },

  /* ---- the reader's own work ---- */

  async 'Save card waits for a card of your own'(open) {
    const page = await open();
    assert.ok(await page.isDisabled('#savecard'));
    assert.match(await page.textContent('#why'), /example card.*your own/);
    assert.equal(await page.getAttribute('#savecard', 'aria-describedby'), 'why');
    const [button, why] = [await page.locator('#savecard').boundingBox(), await page.locator('#why').boundingBox()];
    assert.ok(Math.abs(button.y - why.y) < 40, 'the sentence stands next to the button');
    await choose(page, file('own.bin', hexCard('suite/card-b.hex')));
    assert.ok(await page.isEnabled('#savecard'));
    assert.ok(await page.isHidden('#why'));
    // A file from a link lands on the reader's own card, so it can be saved.
    await page.evaluate(h => { location.hash = h; }, toHash(example.replace('cl = 38', 'cl = 36')));
    await page.waitForFunction(() => /cl = 36/.test(document.getElementById('file').value));
    assert.deepEqual((await download(page, '#savecard')).body, python(example.replace('cl = 38', 'cl = 36'), hexCard('suite/card-b.hex')));
    await page.click('#example');
    assert.ok(await page.isDisabled('#savecard'), 'the example comes with its own card');
  },

  /* The next cases are one promise: no card is saved before its voltages were on the screen. */
  async 'voltages first: the link changes in an open window'(open) {
    const page = await onOwnStick(open, calm);
    await toButton(page);
    await goTo(page, evil);
    const { presses, body } = await saveCard(page);
    assert.equal(presses, 2);
    assert.deepEqual(body, tool(evil, hexCard('suite/card-b.hex')));
  },

  async 'voltages first: a file from the disk, while the page is scrolled'(open) {
    const page = await open('', phone);
    await choose(page, file('mystick.bin', tool(calm, hexCard('suite/card-b.hex'))));
    await page.evaluate(() => scrollBy(0, document.getElementById('link').getBoundingClientRect().top - 8));
    await choose(page, file('from-a-forum.ofp.toml', evil));
    assert.equal((await saveCard(page)).presses, 2);
  },

  async 'voltages first: a key far away switches a format on'(open) {
    const page = await onOwnStick(open, 'ofp = "0.1"\nformats = "xmp"\n' + stick(1100) + '\n'.repeat(60) + '[profile.expo]\nvdd_mv = 1500\nvpp_mv = 2100\n');
    await page.evaluate(() => document.getElementById('sheet').scrollIntoView());
    await cursor(page, '"xmp');
    await page.keyboard.type('+expo');
    await toButton(page);
    assert.match(await page.textContent('#facts'), /EXPO 1.*1\.50 V/);
    assert.equal((await saveCard(page)).presses, 2);
  },

  async 'voltages first: a phone on its side, where the panel covers them'(open) {
    const page = await onOwnStick(open, crowded, { ...phone, viewport: { width: 844, height: 340 } }, withUsers(960));
    assert.equal(await page.locator('#facts li').count(), 7);
    await page.evaluate(() => scrollTo(0, 0));
    assert.equal((await saveCard(page)).presses, 2, 'all missing lines fit on the screen, so the page asks once');
  },

  async 'voltages first: two fingers show only a part of the window'(open) {
    const two = await onOwnStick(open, evil), fingers = await two.context().newCDPSession(two);
    await toButton(two);
    await goTo(two, calm); await goTo(two, evil);
    await fingers.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2.5 });
    const part = () => two.evaluate(() => { const v = visualViewport; return [...document.querySelectorAll('#facts .volt')].filter(e => { const r = e.getBoundingClientRect(); return r.left >= v.offsetLeft - 1 && r.right <= v.offsetLeft + v.width + 1 && r.top >= v.offsetTop - 1 && r.bottom <= v.offsetTop + v.height + 1; }).map(e => e.closest('li').className + e.textContent); });
    const had = new Set(), all = await two.locator('#facts .volt').evaluateAll(v => v.map(e => e.closest('li').className + e.textContent)), lines = await two.locator('#facts li').allTextContents();
    // What is wider than the glass can't be shown there. The question of the browser names every line, so it counts too.
    two.removeAllListeners('dialog');
    two.on('dialog', d => { if (lines.every(l => d.message().includes(l))) all.forEach(v => had.add(v)); d.accept(); });
    for (let n = 0, done = false; !done; n++) {
      assert.ok(n < 9, 'nobody is stuck');
      for (const v of await part()) had.add(v);
      const saved = two.waitForEvent('download', { timeout: 1000 }).then(() => true, () => false);
      await two.evaluate(() => document.getElementById('savecard').click());
      done = await saved;
    }
    assert.deepEqual(all.filter(v => !had.has(v)), [], 'every voltage was on the glass, or in the question');
  },

  async 'voltages first: a screen that is too small for them'(open) {
    // A window of 1280 by 360 at 400 percent. The line about bytes 960 to 1023 never fits above the panel there.
    // The browser itself then shows the lines, and nothing can cover that.
    const page = await onOwnStick(open, crowded, { viewport: { width: 320, height: 90 } }, withUsers(960)), answers = [false, true], asked = [];
    const [tall, free] = await page.evaluate(() => [Math.max(...[...document.querySelectorAll('#facts li')].map(l => l.offsetHeight)), innerHeight - document.getElementById('readout').offsetHeight]);
    assert.ok(tall > free, `one line is higher than the free part of the window: ${tall} and ${free}`);
    page.removeAllListeners('dialog');
    page.on('dialog', d => { asked.push(d.message()); return answers.shift() ? d.accept() : d.dismiss(); });
    let saved = 0;
    page.on('download', () => { saved++; });
    for (let n = 0; n < 12 && !saved; n++) {
      const before = asked.length;
      await page.click('#savecard');
      await page.waitForTimeout(700);
      if (asked.length > before && asked.length === 1) assert.equal(saved, 0, 'a no saves nothing');
    }
    assert.deepEqual([saved, asked.length], [1, 2]);
    for (const words of asked) for (const line of await page.locator('#facts li:not(.ask)').allTextContents()) assert.ok(words.includes(line), 'the question names every line');
  },

  async 'voltages first: Back to the link\'s file'(open) {
    const page = await open(toHash(evil), phone);
    await choose(page, file('mystick.bin', tool(calm, hexCard('suite/card-b.hex'))));
    // The reader sees the lines of their own stick, and presses both buttons where they stand.
    await page.evaluate(() => { const u = document.getElementById('undo'); scrollBy(0, u.getBoundingClientRect().top - 200); });
    await page.waitForTimeout(500);
    await page.click('#undo');
    assert.equal((await saveCard(page)).presses, 2);
    // The same way back a second time, now with the file and the card that the page has already drawn once.
    await page.click('#undo'); await toButton(page); await page.waitForTimeout(500);
    await page.click('#undo'); await toButton(page);
    assert.equal(await text(page), evil);
    assert.equal((await saveCard(page)).presses, 2);
  },

  async 'voltages first: a change and the way back count as new'(open) {
    const page = await onOwnStick(open, evil);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(500);
    await toButton(page);
    await goTo(page, calm);
    await goTo(page, evil);
    assert.equal((await saveCard(page)).presses, 2);
  },

  async 'voltages first: something lies over them'(open) {
    const page = await onOwnStick(open, evil, { viewport: { width: 1440, height: 810 } });
    await goTo(page, calm);
    await page.evaluate(() => { Object.assign(document.body.appendChild(document.createElement('div')).style, { position: 'fixed', inset: 0, background: '#fff', zIndex: 9 }); });
    await goTo(page, evil);
    // The page can't bring them to the light. So the browser itself asks, with all lines, and nobody is stuck.
    page.removeAllListeners('dialog');
    for (const yes of [false, true]) {
      let asked = '';
      page.once('dialog', d => { asked = d.message(); return yes ? d.accept() : d.dismiss(); });
      const saved = page.waitForEvent('download', { timeout: 1200 }).then(() => true, () => false);
      await page.evaluate(() => document.getElementById('savecard').click());
      assert.equal(await saved, yes, 'covered lines count as unseen');
      assert.match(asked, /XMP 1: 6000 MT\/s, CL 38, VDD 1\.50 V, VDDQ 1\.50 V, VPP 2\.10 V[^]*EXPO 1:.*1\.50 V/);
    }
  },

  async 'voltages first: keyboard, screen reader and double click'(open) {
    const page = await onOwnStick(open, calm);
    await toButton(page);
    await goTo(page, evil);
    await page.focus('#savecard');
    assert.match(await spoken(page, 'Save card'), /XMP 1.*VDD 1\.50 V.*EXPO 1.*VPP 2\.10 V/, 'the button is read out with the voltages');
    await toButton(page);
    assert.equal((await saveCard(page, async () => {
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'savecard', 'the focus stays');
      assert.match(await page.textContent('#told'), /1\.50 V|^$/);
    })).presses, 2);
    // A double click is one press: it must not ask and save at once.
    await goTo(page, calm); await toButton(page); await goTo(page, evil); await toButton(page);
    const early = page.waitForEvent('download', { timeout: 900 }).catch(() => null);
    await page.dblclick('#savecard');
    assert.ok(!await early, 'a double click saves nothing');
    assert.equal((await saveCard(page)).presses, 1);
  },

  async 'voltages first: one press is enough for lines that were seen'(open) {
    // On a laptop the lines stand below the button. On a phone the reader has read them, and has scrolled on.
    for (const viewport of [{ width: 1440, height: 810 }, { width: 1366, height: 657 }, { width: 1024, height: 768 }]) {
      const page = await onOwnStick(open, evil, { viewport });
      assert.equal((await saveCard(page)).presses, 1, `${viewport.width} pixels`);
      await page.context().close();
    }
    const page = await onOwnStick(open, evil);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(600);
    assert.ok((await lines(page)).every(l => l.on));
    // A new comment changes no byte, so it takes nothing back.
    await page.evaluate(() => document.getElementById('sheet').scrollIntoView());
    await cursor(page, 'vpp_mv = 2100');
    await page.keyboard.type(' # mine');
    await page.locator('#board h2').first().scrollIntoViewIfNeeded();
    const [d] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => document.getElementById('savecard').click())]);
    assert.deepEqual(readFileSync(await d.path()), tool(evil, hexCard('suite/card-b.hex')));
  },

  async 'two sticks of one kit keep their names apart'(open) {
    const page = await open(), long = 'My new gaming kit, two sticks of 16 GB, dump from slot ', shown = [], card = tool(calm);
    for (const slot of ['A2', 'B2']) {
      await choose(page, file(`${long}${slot}.bin`, card));
      shown.push(await page.textContent('#state'));
      const { name } = await saveCard(page);
      assert.equal(name, `${long}${slot}-new.bin`, 'the saved file has the whole name');
      assert.match(await status(page), new RegExp(`${slot}-new\\.bin`));
    }
    assert.match(shown[0], /^Written on My new gaming.*….*A2\.bin$/);
    assert.match(shown[1], /^Written on My new gaming.*….*B2\.bin$/);
    // An emoji is two units long, and must not be cut in two.
    await choose(page, file(`${'😀'.repeat(50)}.bin`, card));
    assert.doesNotMatch(await page.textContent('#state'), /[\uD800-\uDFFF](?![\uDC00-\uDFFF])(?<![\uD800-\uDBFF][\uDC00-\uDFFF])|�/);
  },

  async 'the file that was opened last wins, also over a slow one'(open) {
    const page = await open(), drop = () => page.evaluate(([a, b]) => {
      const as = (bytes, name) => new File([Uint8Array.from(bytes)], name), slow = as(a, 'first.bin'), read = slow.arrayBuffer.bind(slow);
      slow.arrayBuffer = async () => { await new Promise(done => setTimeout(done, 600)); return read(); };
      for (const f of [slow, b && as(b, 'second.bin')]) if (f) { const e = new Event('drop', { cancelable: true }); e.dataTransfer = { files: [f] }; dispatchEvent(e); }
    }, [[...tool(evil)], [...tool(calm)]]);
    await drop();
    await page.waitForFunction(() => /second\.bin/.test(document.getElementById('state').textContent));
    await page.waitForTimeout(900);
    assert.equal(await page.textContent('#state'), 'Written on second.bin');
    await right(page, tool(calm));
    // The same if the reader has gone on to another file in the meantime.
    await page.evaluate(b => { const slow = new File([Uint8Array.from(b)], 'late.bin'), read = slow.arrayBuffer.bind(slow); slow.arrayBuffer = async () => { await new Promise(done => setTimeout(done, 600)); return read(); }; const e = new Event('drop', { cancelable: true }); e.dataTransfer = { files: [slow] }; dispatchEvent(e); }, [...tool(evil)]);
    await page.click('#example');
    await page.waitForTimeout(900);
    assert.equal(await text(page), example);
  },

  async 'the page doesn\'t start inside another website'(open) {
    // There, a box of the other website could lie over the voltages.
    const page = await open('', { early: async p => { await p.setContent(`<iframe src="${site.page}${toHash(evil)}" style="width:390px;height:664px"></iframe>`); } });
    const frame = page.frames()[1] ?? await page.waitForEvent('framenavigated');
    await frame.waitForSelector('#file', { state: 'attached' });
    const link = frame.locator(`a[href="${site.page}${toHash(evil)}"]`);
    await link.waitFor();
    assert.ok((await link.boundingBox()).y < 150, 'the way out stands at the top');
    assert.match(await frame.textContent('#wait'), /another website/);
    await page.waitForTimeout(400);
    assert.ok(!await frame.evaluate(() => document.documentElement.classList.contains('ready')));
    assert.ok(await frame.evaluate(() => document.getElementById('main').inert));
    assert.equal(await frame.inputValue('#file'), '');
    const [own] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
    await own.waitForSelector('html.ready');
    assert.equal(await text(own), evil, 'and it opens the same file in a window of its own');
  },

  async 'a page that can\'t start says so at the top'(open, problems) {
    const top = async (page, what) => {
      const says = page.getByText('needs JavaScript').first();
      await says.waitFor();
      const box = await says.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height < 260 && box.height > 10, `${what}: at y = ${Math.round(box.y)}`);
      assert.match(await says.innerText(), /ofp\.py/, 'and names another way');
    };
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 664 }]) {
      const page = await open('', { viewport, javaScriptEnabled: false, early: async p => { await p.goto(site.page); } });
      await top(page, 'without JavaScript');
      assert.match(await page.locator('body').innerText(), /JavaScript is switched off/);
    }
    for (const name of ['app.js', 'explain.js']) {
      const page = await open('', { early: async p => { await p.route(`**/${name}`, r => r.abort()); await p.goto(site.page); } });
      await top(page, `without ${name}`);
      assert.ok(await page.evaluate(() => { document.getElementById('file').focus(); return document.activeElement !== document.getElementById('file'); }), 'nobody types into a page that can\'t keep it');
    }
    // Slow scripts. Whoever types before they are there must not lose it, so the field is closed until then.
    const page = await open('', { early: async p => { await p.route('**/app.js', async r => { await new Promise(done => setTimeout(done, 1200)); await r.continue(); }); await p.goto(site.page, { waitUntil: 'commit' }); } });
    await page.waitForSelector('#file');
    await page.mouse.click(200, 400); await page.keyboard.type('my own text');
    assert.equal(await text(page), '');
    await page.waitForSelector('html.ready');
    assert.equal(await text(page), example);
    assert.ok(!await page.getByText('needs JavaScript').first().isVisible(), 'and the sentence is gone');
    problems.length = 0; // the browser reports the files that this case has just held back
  },

  async 'a link that a program has changed never opens the example in silence'(open) {
    const link = toHash(evil);
    for (const hash of ['#' + link, link.toUpperCase(), link.replace('#ofp1', '#OFP1'), '# ' + link.slice(1), '#%23' + link.slice(1)]) {
      const page = await open(hash);
      assert.match(await status(page), /^This link is damaged\..*You see the example instead\.$/, hash.slice(0, 12));
      assert.equal(await text(page), example);
      await page.context().close();
    }
    const page = await open('#check-our-claim');
    assert.equal(await status(page), '', 'any other address is no broken link');
  },

  async 'a long paste with a hidden character doesn\'t freeze the page'(open) {
    for (const [lines, most] of [[1000, 6000], [1900, 14_000]]) {
      const page = await open(), long = evil + '# a\n'.repeat(lines) + '# b\u00A0c';
      await page.evaluate(t => navigator.clipboard.writeText(t), long);
      await page.evaluate(() => { const a = document.getElementById('file'); a.focus(); a.select(); });
      const since = Date.now();
      await page.keyboard.press('Control+V');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))));
      assert.ok(Date.now() - since < most, `${lines} lines took ${Date.now() - since} ms`);
      await right(page, tool(evil));
      assert.equal((await download(page, '#savefile')).body.toString(), long);
      await page.click('#file'); await page.keyboard.press('Control+Z');
      assert.equal(await text(page), example, 'one Ctrl+Z takes it back');
      await page.context().close();
    }
    const page = await open(), since = Date.now();
    await page.evaluate(t => navigator.clipboard.writeText(t), '# a\n'.repeat(9000) + '\u00A0');
    await page.click('#file'); await page.keyboard.press('Control+V');
    await page.waitForFunction(() => /more than 2,000 lines/.test(document.getElementById('status').textContent));
    assert.ok(Date.now() - since < 5000, 'far too many lines are refused at once');
    assert.equal(await text(page), example);
  },

  async 'a long text from a phone\'s own clipboard doesn\'t freeze the page'(open) {
    // Such a keyboard types the whole text at once, without a paste. The browser then reports every line of it.
    for (const last of ['# b\u00A0c', '# b c']) {
      const page = await open(), long = evil + '# a\n'.repeat(400) + last;
      await page.click('#file'); await page.keyboard.press('Control+A');
      const since = Date.now();
      await page.keyboard.insertText(long);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))));
      assert.ok(Date.now() - since < 2500, `400 lines took ${Date.now() - since} ms`);
      await right(page, tool(evil));
      assert.equal((await download(page, '#savefile')).body.toString(), long);
      await page.click('#file'); await page.keyboard.press('Control+Z');
      assert.equal(await text(page), example, 'one Ctrl+Z takes it back');
      await page.context().close();
    }
  },

  async 'the licence of the card\'s bytes comes with the page'(open) {
    const page = await open(), link = page.locator('footer a[href="MIT-ubihazard.txt"]');
    assert.match(await link.locator('..').innerText(), /40 bytes of the example card.*MIT licence/s);
    const text = await page.evaluate(async () => (await fetch('MIT-ubihazard.txt')).text());
    assert.equal(text, readFileSync(join(root, 'LICENSES/MIT-ubihazard.txt'), 'utf8'));
  },

  async 'the reader\'s own file is never lost'(open, problems) {
    const A = toHash(example.replace('cl = 38', 'cl = 40')), B = toHash(example.replace('cl = 38', 'cl = 42'));
    const own = example.replace('cl = 38', 'cl = 36'), go = (page, h) => page.evaluate(x => { location.hash = x; }, h);
    const has = (page, t) => page.waitForFunction(x => document.getElementById('file').value === x, t).catch(async () => assert.equal(await text(page), t));
    const edited = async () => { const page = await open(); await type(page, 'cl = 38', 1, '6'); return page; };
    const linked = h => example.replace('cl = 38', h === A ? 'cl = 40' : 'cl = 42');

    let page = await edited();
    await go(page, A); await has(page, linked(A));
    await page.goBack(); await has(page, own);
    await page.goForward(); await has(page, linked(A));
    await page.click('#undo'); await has(page, own);

    page = await edited();
    await go(page, A); await has(page, linked(A));
    await go(page, B); await has(page, linked(B));
    await page.click('#link');
    await go(page, '#ofp1.damaged');
    await page.waitForFunction(() => /damaged/.test(document.getElementById('status').textContent));
    await page.click('#undo'); await has(page, own);

    // Own file, link A, one key, link B: both own files are still there.
    page = await edited();
    await go(page, A); await has(page, linked(A));
    await type(page, 'trp = 38', 1, '9');
    await go(page, B); await has(page, linked(B));
    await page.click('#undo'); await has(page, linked(A).replace('trp = 38', 'trp = 39'));
    assert.ok(await page.isVisible('#foreign'), 'still a stranger\'s file, with one key');
    await page.click('#undo'); await has(page, own);
    assert.ok(await page.isHidden('#foreign'));

    page = await edited();
    await page.click('#example'); await has(page, example);
    await type(page, 'trp = 38', 1, '9');
    const second = example.replace('trp = 38', 'trp = 39');
    await page.click('#undo'); await has(page, own);
    await page.click('#undo'); await has(page, second);

    // The browser asks before the page goes away, but only while there is something to lose.
    const asked = async p => { await p.close({ runBeforeUnload: true }); await new Promise(done => setTimeout(done, 400)); return problems.splice(0, problems.length, ...problems.filter(x => !/beforeunload/.test(x))).some(x => /beforeunload/.test(x)); };
    assert.equal(await asked(page), true, 'after an edit');
    page = await edited();
    await page.click('#savefile');
    assert.equal(await asked(page), false, 'not after Save file');
    page = await open();
    await page.click('#more'); await page.click('#example');
    assert.equal(await asked(page), true, 'also while the edit is out of sight');
  },

  async 'every file of the suite works on the page'(open) {
    const folder = name => readdirSync(join(root, 'suite', name)).filter(f => f.endsWith('.toml')).map(f => [f, readFileSync(join(root, 'suite', name, f))]);
    /** The bytes that the suite expects, first on card A and then on card B. */
    const expected = f => readFileSync(join(root, 'suite/write', f.replace('.ofp.toml', '.hex')), 'utf8').split(/^#.*$/m).map(b => b.replace(/\s/g, '')).filter(Boolean);
    const page = await open(), show = async t => { await page.evaluate(h => { document.getElementById('status').textContent = ''; location.hash = h; }, toHash(t)); await page.waitForFunction(() => document.getElementById('status').textContent); };
    for (const [n, card] of ['a', 'b'].entries()) {
      if (n) await choose(page, file('card-b.bin', hexCard('suite/card-b.hex')));
      for (const [f, raw] of folder('write')) {
        await show(raw.toString());
        assert.equal((await bytes(page)).toString('hex').toUpperCase(), expected(f)[n].toUpperCase(), `${f} on card ${card}`);
        assert.match(await page.textContent('#facts'), /V/, f);
        if (n) continue;
        assert.deepEqual((await download(page, '#savefile')).body, raw, `${f}: Save file gives back the same bytes`);
        // The cursor goes through every line, and the panel always has a true form.
        const odd = await page.evaluate(async () => {
          const a = document.getElementById('file'), out = [];
          for (let at = 0, line = 1; at >= 0 && at <= a.value.length; line++) {
            a.focus(); a.setSelectionRange(at, at); document.dispatchEvent(new Event('selectionchange'));
            await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
            const big = document.getElementById('big').textContent, words = document.getElementById('words').textContent;
            if (big !== `Line ${line}` || !words.trim() || /undefined|NaN|null|\[object/.test(words)) out.push([line, big, words]);
            const next = a.value.indexOf('\n', at); if (next < 0) break; at = next + 1;
          }
          return out;
        });
        assert.deepEqual(odd, [], f);
      }
    }
    await page.click('#example'); // back to card A, because some files are refused only on this card
    for (const [f, raw] of folder('refuse')) {
      const t = raw.toString(), utf8 = Buffer.from(t).equals(raw);
      if (utf8 && t) await show(t); else await choose(page, file(f, raw));
      if (!utf8 || !t) { assert.ok(await status(page), `${f} gets a sentence`); continue; }
      assert.match(await page.textContent('#facts'), /No bytes yet/, f);
      // With line 0 no line is to blame. Then none is marked, and the panel must say why the file is refused.
      const { line } = module.write(raw, cardA);
      assert.deepEqual(await page.locator('.ln.wrong').evaluateAll(all => all.map(l => [...l.parentElement.children].indexOf(l) + 1)), line ? [line] : [], `${f}: the right line is marked`);
      if (!line) assert.match(await page.textContent('#words'), /no line is wrong.*almost always helps/, f);
      assert.ok(await page.isDisabled('#savecard'), f);
    }
  },

  async 'the file of a link is never lost'(open) {
    const linked = example.replace('cl = 38', 'cl = 40'), A = toHash(linked), other = hexCard('suite/card-b.hex'), mine = python(example, other), go = (page, h) => page.evaluate(x => { location.hash = x; }, h);
    const has = (page, t) => page.waitForFunction(x => document.getElementById('file').value === x, t).catch(async () => assert.equal(await text(page), t));
    const back = async (page, label, says) => { assert.equal(await page.textContent('#undo'), label); await page.click('#undo'); assert.match(await status(page), says); };
    // The main path: a link, then the reader's own stick, then the link's file on that stick.
    let page = await open(A);
    await choose(page, file('stick.bin', mine));
    assert.notEqual(await text(page), linked);
    await back(page, 'Back to the link\'s file', /^The file from the link is back/);
    await has(page, linked);
    assert.ok(await page.isVisible('#foreign'), 'it is still somebody else\'s');
    assert.equal(await page.textContent('#state'), 'Written on stick.bin', 'and the reader\'s card stays');
    const saved = await download(page, '#savecard');
    assert.deepEqual(saved.body, python(linked, other));
    assert.equal(saved.name, 'stick-from-link.bin', 'the name says whose settings these are');
    assert.match(await status(page), /The settings came with the link\.$/);
    await back(page, 'Back to my file', /^Your file is back/);
    assert.ok(await page.isHidden('#foreign'));
    assert.equal((await download(page, '#savecard')).name, 'stick-new.bin');
    // Example, and a file from the computer.
    page = await open(A);
    await page.click('#example'); await has(page, example);
    await back(page, 'Back to the link\'s file', /link is back/); await has(page, linked);
    await choose(page, file('mine.toml', example.replace('cl = 38', 'cl = 36')));
    await back(page, 'Back to the link\'s file', /link is back/); await has(page, linked);
    await back(page, 'Back to my file', /^Your file is back/); await has(page, example.replace('cl = 38', 'cl = 36'));
    // The Back button of the browser brings the reader's own file, and never calls a stranger's file "yours".
    page = await open(A);
    await page.click('#example'); await has(page, example);
    await go(page, toHash(example.replace('cl = 38', 'cl = 42'))); await has(page, example.replace('cl = 38', 'cl = 42'));
    await page.goBack(); await has(page, example);
    assert.match(await status(page), /This is the example again/);
  },

  async 'sentence: a card that only looks empty'(open) {
    // Both profiles look absent, but their bytes hold 1.50 V. "No fast profile yet" would hide that.
    // No file can write such a card, so it is made here: a normal one, then no clocks, then new checksums.
    const card = tool('ofp = "0.1"\n' + stick(1500)), page = await open();
    card.fill(0, 709, 711); card.fill(0, 846, 848);
    for (const [from, to] of [[704, 766], [832, 958]]) card.writeUInt16LE(crc(card.subarray(from, to)), to);
    await choose(page, file('quiet.bin', card));
    assert.match(await status(page), /^quiet\.bin has no fast profile that OFP can read, but bytes 640 to 1023 aren't empty\. The example stays, and is written on this card now\.$/);
    await right(page, tool(example, card));
    await choose(page, file('blank.bin', cardA));
    assert.match(await status(page), /^blank\.bin has no fast profile yet\./);
  },

  async 'every sentence says whose file it is'(open) {
    const linked = example.replace('cl = 38', 'cl = 40'), go = (page, h) => page.evaluate(x => { document.getElementById('status').textContent = ''; location.hash = x; }, h);
    const damaged = async page => { await go(page, '#ofp1.damaged' + Math.random()); await page.waitForFunction(() => document.getElementById('status').textContent); return status(page); };
    let page = await open(toHash(linked));
    assert.match(await damaged(page), /The file from the link is still here\.$/);
    await choose(page, file('blank.bin', cardA));
    assert.match(await status(page), /The file from the link stays, and is written on this card now/);
    assert.ok(await page.isVisible('#foreign'));
    assert.equal(await text(page), linked);
    page = await open();
    assert.match(await damaged(page), /The example is still here\.$/);
    await type(page, 'cl = 38', 1, '6');
    assert.match(await damaged(page), /Your file is still here\.$/);
  },

  async 'a link in the middle of a letter keeps what was typed'(open) {
    const linked = example.replace('cl = 38', 'cl = 40'), page = await open(), keyboard = await page.context().newCDPSession(page);
    await cursor(page, 'kind = "card"');
    // Four signs of an input method that aren't confirmed yet. Until now the page hadn't heard of them.
    await keyboard.send('Input.imeSetComposition', { text: 'かなかな', selectionStart: 4, selectionEnd: 4 });
    const half = await text(page);
    assert.match(half, /かなかな/);
    await page.evaluate(h => { location.hash = h; }, toHash(linked));
    await page.waitForFunction(x => document.getElementById('file').value === x, linked);
    // The end of the letter comes late, when the other file is already there. It must not count as an edit.
    await page.evaluate(() => document.getElementById('file').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    assert.equal(await text(page), linked);
    assert.equal(new URL(page.url()).hash, toHash(linked), 'the address still holds this file');
    assert.equal(await page.textContent('#undo'), 'Back to my file');
    await page.click('#undo');
    assert.equal(await text(page), half);
  },

  async 'nothing breaks before the page is ready'(open, problems) {
    const linked = example.replace('cl = 38', 'cl = 40'), page = await open();
    await page.route('**/ofp.wasm', async r => { await new Promise(done => setTimeout(done, 1500)); await r.continue(); });
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('#legend button'));
    assert.ok(!await page.evaluate(() => document.documentElement.classList.contains('ready')));
    await page.evaluate(h => { location.hash = h; }, toHash(linked));
    // A click, a letter and a dropped file, all too early.
    await page.evaluate(() => { for (const b of document.querySelectorAll('#tools button')) { const r = b.getBoundingClientRect(); document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.click(); } });
    await page.mouse.click(200, 400); await page.keyboard.type('x');
    await page.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['ofp'], 'early.toml')); dispatchEvent(new DragEvent('drop', { dataTransfer: d, cancelable: true })); });
    await page.waitForSelector('html.ready');
    await page.waitForTimeout(200);
    assert.equal(await text(page), linked, 'the last address counts');
    assert.deepEqual(problems, []);
    // If the page can't start, a screen reader hears it too, and no button leads to an error.
    await page.unroute('**/ofp.wasm');
    await page.route('**/ofp.wasm', r => r.fulfill({ status: 404, body: '' }));
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => /couldn't start/.test(document.getElementById('live')?.textContent));
    assert.match(await status(page), /couldn't start/);
    assert.ok(await page.evaluate(() => document.getElementById('main').inert));
    assert.ok(await page.evaluate(() => !document.getElementById('live').closest('[inert]')), 'a screen reader can reach the message');
    problems.length = 0; // the browser reports the missing file that this case has just provoked
  },

  async 'the address and the page always agree'(open) {
    const A = toHash(example.replace('cl = 38', 'cl = 40')), hash = page => new URL(page.url()).hash;
    let page = await open(A);
    assert.equal(hash(page), A);
    await page.click('#example');
    assert.equal(hash(page), '');
    await page.reload(); await page.waitForSelector('html.ready');
    assert.equal(await text(page), example, 'a reload shows what was there');
    page = await open(A);
    await choose(page, file('mine.toml', example));
    assert.equal(hash(page), '');
    page = await open();
    await page.evaluate(h => { location.hash = h; }, A);
    await page.waitForFunction(() => /cl = 40/.test(document.getElementById('file').value));
    await page.goBack();
    await page.waitForFunction(() => /cl = 38/.test(document.getElementById('file').value));
    assert.equal(await text(page), example, 'Back, without a file of your own, gives the example');
    page = await open('#ofp1.damaged');
    assert.equal(hash(page), '', 'a damaged link isn\'t what the page shows');
  },

  async 'the warning about a stranger\'s file stays until another file is there'(open) {
    const page = await open(toHash(example)), warned = () => page.isVisible('#foreign');
    assert.match(await page.textContent('#foreign'), /^This file came with a link\. Look at it before you use it\.$/); // it can be the reader's own link
    // A description counts for a screen reader even while it is hidden, so it may only be there while it is true.
    const heard = s => spoken(page, { '#file': 'OFP file', '#savecard': 'Save card' }[s]);
    assert.match(await heard('#file'), /came with a link/);
    await page.click('#more'); assert.ok(await warned(), 'after an edit');
    await page.click('#savefile'); assert.ok(await warned(), 'after a save');
    await page.click('#link'); assert.ok(await warned(), 'after Copy link');
    await page.click('#example'); assert.ok(!await warned());
    await page.click('#undo'); assert.ok(await warned(), 'it comes back with the file');
    await choose(page, file('mine.toml', example)); assert.ok(!await warned());
    assert.doesNotMatch(await heard('#file'), /came with a link/);
    assert.match(await heard('#savecard'), /example card/);
    await choose(page, file('own.bin', python(example)));
    assert.match(await heard('#savecard'), /^XMP 1: .*VDD 1\.\d\d V/, 'an own card can be saved, and the button is read out with its voltages');
  },

  /* ---- sentences ---- */

  async 'sentence: where a stranger starts, and what isn\'t covered'(open) {
    const page = await open(), footer = await page.textContent('footer');
    assert.match(await page.textContent('#intro'), /Start: open a dump of your own stick, or change a number\./);
    await page.click('.cell[data-at="837"]');
    assert.match(await page.textContent('#readout'), /bits 1 and 5/);
    for (const limit of [/two bits in EXPO/, /XMP profile 3/, /user profiles/, /EXPO 1\.2/, /RDIMM/, /CUDIMM/]) assert.match(footer, limit);
    assert.ok(await page.locator('footer a[href$="SPEC.md#8-what-is-not-covered-yet"]').count());
  },
  async 'sentence: the first screen says what this is, and how far it is'(open) {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1024, height: 768 }, { width: 1366, height: 657 }, { width: 1440, height: 810 }]) {
      const page = await open('', { viewport }), words = (await page.innerText('#intro')).replace(/\s+/g, ' '), box = await page.locator('#intro').boundingBox(), panel = await page.locator('#readout').boundingBox();
      for (const part of [/^A DDR5 memory stick can run faster/, /right settings/, /1,024 bytes/, /its card/, /dump is a copy/, viewport.width < 760 ? /Below is one small text file, and under it the bytes/ : /Left is one small text file, right the bytes/, /draft/, /every byte that the factory wrote/, /one real stick/, /haven't started a computer with a card made this way/]) assert.match(words, part, `${viewport.width} pixels`);
      assert.ok(box.y >= 0 && box.y + box.height <= (viewport.width < 760 ? panel.y : viewport.height), `on the first screen of ${viewport.width} pixels`);
      // And the places are true: the file and the board really stand where the sentence says.
      const [file, board] = [await page.locator('#sheet').boundingBox(), await page.locator('#xmp').boundingBox()];
      assert.ok(viewport.width < 760 ? box.y + box.height <= file.y && file.y + file.height <= board.y : file.x + file.width <= board.x, `the places at ${viewport.width} pixels`);
      // The number that everything starts from is on the first screen too, except on a phone.
      if (viewport.width > 760) { const [cl, sheet] = [await page.locator('.ln.on').boundingBox(), await page.locator('#sheet').boundingBox()]; assert.ok(cl.y + cl.height <= Math.min(sheet.y + sheet.height, viewport.height), `cl is in sight at ${viewport.width} pixels`); }
      assert.doesNotMatch(await page.textContent('body'), /(white|green) part/, 'in dark mode nothing is white');
      await page.context().close();
    }
    // For somebody with a link on a phone, the warning and the voltages come first.
    const top = async (p, s) => (await p.locator(s).boundingBox()).y, small = { viewport: { width: 390, height: 844 } }, page = await open(toHash(example), small);
    assert.ok(await top(page, '#foreign') < await top(page, '#facts') && await top(page, '#facts') < await top(page, '#intro'));
    await page.click('#example');
    assert.ok(await top(page, '#intro') < await top(page, '#facts') && await top(page, '#facts') < await top(page, '#tools'));
  },
  async 'sentence: a stick may hold one format only'(open) {
    const footer = await (await open()).textContent('footer');
    assert.doesNotMatch(footer, /twice/);
    assert.match(footer, /OFP writes 192 bytes for Intel XMP, its header and two profiles, and 128 bytes for AMD EXPO/);
    assert.doesNotMatch(footer, /full list/, 'the page names more than the list has');
  },
  async 'no file of the page names a folder of the person who built it'() {
    const dist = new URL('../dist/', import.meta.url);
    for (const f of readdirSync(dist)) assert.doesNotMatch(readFileSync(new URL(f, dist), 'latin1'), /[\\/](Users|home)[\\/]/i, f);
  },
  async 'blank characters get a box too'(open) {
    const page = await open();
    for (const c of ['\u2800', '\u{1D159}', '\u00AD', '\u200B', '\u202E', '\u2028', '\u3164', '\uFFFC', '\0', '\uFEFF', '\u034F', '\u{E0041}', '\u{16FE4}', '\u{13441}', '\u303F']) {
      const t = `# a${c}b\n${example}`, name = 'U+' + c.codePointAt(0).toString(16);
      await page.evaluate(h => { location.hash = h; }, toHash(t));
      await page.waitForFunction(() => /^# a.+b\n/su.test(document.getElementById('file').value));
      assert.equal(await page.locator('.ln').first().locator('.odd').count(), 1, name);
      assert.equal((await download(page, '#savefile')).body.toString(), t, name);
      await page.click('#example');
    }
  },
  async 'sentence: ofp.py is another program, and the card has a public part'() {
    const made = f => readFileSync(new URL(`../dist/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(made('index.html'), /The same tool/);
    for (const f of ['index.html', 'app.js', 'explain.js', 'fields.js']) assert.doesNotMatch(made(f), /public half/, f);
  },
  async 'sentence: no colour needs a browser from 2024'() {
    assert.doesNotMatch(readFileSync(new URL('../dist/style.css', import.meta.url), 'utf8'), /light-dark\(/);
  },
  async 'sentence: a checksum proves nothing'(open) {
    const page = await open();
    await page.click('#legend [data-o="6"]');
    assert.doesNotMatch(await page.textContent('#readout'), /prove/);
  },
  async 'sentence: an unused byte isn\'t always 0'(open) {
    const page = await open();
    await page.click('#legend [data-o="0"]');
    assert.match(await page.textContent('#readout'), /cl_list/);
    assert.doesNotMatch(await page.textContent('#readout'), /always 0/);
    await page.fill('#file', example.replace('cl = 38', 'cl = 38\ncl_list = [98]\nboost = 7'));
    const now = await bytes(page);
    assert.ok(now[715 - 640] && now[763 - 640], 'a file can fill them');
  },
  async 'sentence: a file can change a marker'(open) {
    const page = await open();
    await page.click('#legend [data-o="4"]');
    assert.doesNotMatch(await page.textContent('#readout'), /Fixed/);
    assert.match(await page.textContent('#readout'), /revision/);
    assert.equal(await page.locator('#big .cell').evaluate(c => getComputedStyle(c, '::before').opacity), '1', 'the panel shows how a marker looks');
  },
  async 'sentence: a hidden character behind a number gets its name'(open) {
    const page = await open();
    for (const [c, name] of [['\u00A0', 'U+00A0'], ['\u200B', 'U+200B'], ['\u2028', 'U+2028'], ['\u202E', 'U+202E']]) {
      await page.evaluate(h => { location.hash = h; }, toHash(example.replace('cl = 38', `cl = 38${c}`)));
      await page.waitForFunction(n => document.getElementById('note').textContent.includes(n), name).catch(() => {});
      assert.match(await page.textContent('#note'), /hidden character/);
      assert.ok((await page.textContent('#note')).includes(name));
      assert.ok(!(await page.textContent('body')).includes(c), 'and never stands raw on the page');
    }
  },
  async 'sentence: why a line changes nothing'(open) {
    const page = await open(), why = async (from, to, line) => {
      await page.fill('#file', example.replace(from, to));
      assert.equal(await page.getAttribute('#file', 'aria-invalid'), 'false', to);
      await cursor(page, line);
      await page.waitForFunction(l => document.querySelector('.ln.on')?.textContent.startsWith(l), line);
      return page.textContent('#words');
    };
    const bad = [], is = async (want, ...rest) => { const said = await why(...rest); if (!want.test(said) || !/more exact/.test(want.source) && /more exact/.test(said)) bad.push(`${rest.at(-1)}: ${said}`); };
    await is(/more exact/, 'tras = 78', 'tras = 78\ntaa_ps = 13000\ncl_list = [38]', 'cl = 38');
    await is(/more exact/, 'vdd_mv = 1250', 'vdd_mv = 1250\ntrc_ps = 40000\n[profile.xmp]\nvdd_mv = 1300\n[profile.expo]\nvdd_mv = 1300', 'vdd_mv = 1250');
    await is(/doesn't ask for XMP/, 'ofp = "0.1"', 'ofp = "0.1"\nformats = "expo"', 'name = ');
    await is(/doesn't ask for XMP/, /^ofp = "0.1"([^]*)vdd_mv = 1250/m, 'ofp = "0.1"\nformats = "expo"$1vdd_mv = 1250\nboost = 7', 'boost = 7');
    await is(/skipped in EXPO/, 'vdd_mv = 1250', 'vdd_mv = 1250\n[profile.expo]\nskip = true\ntrp_ps = 9000', 'trp_ps = 9000');
    await is(/finer timings/, 'vdd_mv = 1250', 'vdd_mv = 1250\nfine = false\ntrtp_ps = 7000', 'trtp_ps = 7000');
    await is(/\[\[unknown\]\]/, 'vdd_mv = 1250', 'vdd_mv = 1250\nboost = 7\n[[unknown]]\nat = 763\nbytes = [9]', 'boost = 7');
    assert.deepEqual(bad, []);
  },
  async 'sentence: an [[unknown]] on a byte that it must not write'(open) {
    const page = await open('', phone), before = await bytes(page), three = { 'at = 705\nbytes = [0x30]': /^Byte 705 holds a voltage, vdd_mv of XMP profile 1\. .*Write vdd_mv in \[profile\.xmp\] instead\.$/, 'at = 958\nbytes = [1]': /^Byte 958 is part of a checksum\. .*leave this byte out\.$/,
      'at = 839\nbytes = [1, 2, 3, 0x30, 0x30, 0x30, 4]': /^Byte 842 holds a voltage, vdd_mv of EXPO profile 1\..*The bytes behind it need another \[\[unknown\]\]\.$/ };
    for (const [lines, says] of Object.entries(three)) {
      const t = `${example}\n[[unknown]]\n${lines}\n`, line = t.split('\n').indexOf('[[unknown]]') + 1;
      await page.fill('#file', t);
      assert.match(await page.textContent('#note'), says);
      assert.deepEqual(await page.locator('.ln').evaluateAll(all => all.flatMap((l, i) => l.classList.contains('wrong') ? [i + 1] : [])), [line], 'the line of the table is marked');
      const note = await page.locator('#note').boundingBox(), paper = await page.locator('#paper').boundingBox();
      assert.ok(note.x >= 0 && note.x + note.width <= 390 && note.y + note.height <= paper.y + paper.height + 1, `the whole sentence stands on the paper: ${JSON.stringify([note, paper])}`);
      assert.deepEqual(await bytes(page), before);
      assert.match(await page.textContent('#state'), new RegExp(`^Old bytes.*Fix line ${line} to renew them`));
      await page.waitForFunction(n => document.getElementById('live').textContent.startsWith(`Line ${n}: Byte `), line);
    }
  },
  async 'sentence: a file that is refused by chance blames nobody'(open) {
    // An ordinary file, with nothing special in it. Its EXPO bytes happen to be a right XMP profile too.
    const t = refused(x => tool(x))['an ordinary file with one profile, by chance'][0], page = await open('', phone), words = () => page.textContent('#words');
    await page.fill('#file', t.replace('tras = 84', 'tras = 8'));
    const before = await bytes(page);
    await type(page, 'tras = 8', 0, '4');
    assert.match(await words(), /^This file needs one small change.*no line is wrong\. Another value for tras_ps in \[profile\.expo\] almost always helps, for example 1 more: tras_ps = 24697\. Both formats still show the last file that worked\.$/);
    assert.equal(await page.locator('.ln.wrong').count(), 0);
    assert.ok(await page.isHidden('#note'));
    assert.deepEqual(await bytes(page), before);
    assert.equal(await page.textContent('#state'), 'Old bytes They belong to the last file that worked.');
    await page.waitForFunction(() => /^On this card, the EXPO bytes of the file.*no line is wrong/.test(document.getElementById('live').textContent));
    const panel = await page.locator('#readout').evaluate(r => ({ hidden: r.scrollHeight - r.clientHeight, share: r.getBoundingClientRect().height / innerHeight }));
    assert.ok(panel.hidden < 2 && panel.share < .6, `the panel shows all of it, and leaves room for the file: ${JSON.stringify(panel)}`);
    // Whoever looks at a byte still finds the reason.
    await page.click('.cell[data-at="705"]');
    await page.click('#words .go:has-text("Why these bytes are old")');
    assert.match(await words(), /^This file needs one small change/);
    // And the advice is right.
    await page.fill('#file', t + '[profile.expo]\ntras_ps = 24697\n');
    await right(page, python(t + '[profile.expo]\ntras_ps = 24697\n'));
    await page.waitForFunction(() => document.getElementById('live').textContent === 'The file works again.');
    // It depends on the card too. This healthy card without a profile differs from card A only in two refresh times, and
    // there the example is refused by chance. The reader can still open it.
    const rare = Buffer.from(cardA), other = await open('', phone); rare[42] = 181; rare[44] = 8; rare[46] = 0; rare.writeUInt16LE(crc(rare.subarray(0, 510)), 510);
    await choose(other, file('rare.bin', rare));
    assert.equal(await status(other), 'rare.bin has no fast profile yet. The example stays.', 'and it doesn\'t say that the example is written on it');
    assert.match(await other.textContent('#words'), /^This file needs one small change/);
    await other.fill('#file', example.replace('vdd_mv = 1250', 'vdd_mv = 1200'));
    assert.deepEqual((await saveCard(other)).body, python(example.replace('vdd_mv = 1250', 'vdd_mv = 1200'), rare));
  },
  async 'sentence: a card that OFP can\'t describe yet isn\'t damaged'(open) {
    const page = await open('', phone), all = readdirSync(join(root, 'suite/read')).filter(f => /^refuse-(4[1-9]|5\d)-/.test(f));
    assert.equal(all.length, 11);
    for (const f of all) {
      await choose(page, file('mystick.bin', hexCard('suite/read/' + f)));
      assert.match(await status(page), /^mystick\.bin: (This card|Bytes? \d+).*(describe|Nobody can tell).* Nothing has changed\.$/, f);
      assert.doesNotMatch(await status(page), /damaged|wrong|fix/, f);
      assert.equal(await text(page), example, f);
    }
  },
  async 'sentence: a card with unexplained bytes'(open) {
    const page = await open();
    await choose(page, file('own.bin', python(example)));
    assert.doesNotMatch(await status(page), /every byte has/);
    assert.match(await status(page), /3 of them are marked as unknown/);
  },
  async 'sentence: a healthy card with a third XMP profile isn\'t damaged'(open) {
    const page = await open(), third = python('ofp = "0.1"\nformats = "xmp"\n' + example.replace('ofp = "0.1"\n', ''));
    const seal = (from, to) => { let c = 0; for (const b of third.subarray(from, to)) { c ^= b << 8; for (let i = 0; i < 8; i++) c = (c & 0x8000 ? c << 1 ^ 0x1021 : c << 1) & 0xFFFF; } third.writeUInt16LE(c, to); };
    third.copyWithin(832, 704, 768); third[643] |= 4; seal(640, 702); seal(832, 894);
    await choose(page, file('three.bin', third));
    assert.match(await status(page), /XMP profile 3.*This version of OFP can't describe/);
    assert.doesNotMatch(await status(page), /damaged/);
    third[850] ^= 1; // the same card with one wrong bit really is damaged
    await choose(page, file('three.bin', third));
    assert.match(await status(page), /damaged/);
  },

  /* ---- for everybody ---- */

  async 'browser zoom makes every text larger'(open) {
    const page = await open(), texts = ['#intro p', '#mirror', '#link', '#facts li', '.cell', '#words p', '.label', '#legend button', 'footer p', '.go'];
    for (const [width, height] of [[2560, 1300], [1920, 950], [1536, 810], [1366, 657]]) {
      let before = null, first;
      // A zoom of 150 percent is a window of two thirds. What counts is the size on the glass.
      for (const zoom of [1, 1.1, 1.25, 1.5, 1.75, 2]) {
        await page.setViewportSize({ width: Math.round(width / zoom), height: Math.round(height / zoom) });
        const sizes = await page.evaluate(all => all.map(s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize)), texts), now = sizes.map(s => s * zoom);
        first ??= now;
        // The buttons in the panel get smaller where the page takes the form of a phone, and are still far above 150 percent.
        now.forEach((s, i) => assert.ok(!before || s > before[i] || texts[i] === '.go', `${texts[i]} on ${width} pixels: ${s.toFixed(1)} at ${zoom * 100} percent, and ${before?.[i].toFixed(1)} before`));
        before = now;
      }
      before.forEach((s, i) => assert.ok(s >= first[i] * 1.5, `${texts[i]} on ${width} pixels: 200 percent makes ${(s / first[i] * 100).toFixed(0)}`));
    }
  },

  async 'the panel never hides what has the focus'(open) {
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }, { width: 683, height: 384 }, { width: 1366, height: 657 }]) {
      const page = await open('', { viewport });
      // Every byte, with the arrow keys, forwards and backwards.
      const hidden = await page.evaluate(() => {
        const out = new Set(), panel = document.getElementById('readout');
        for (const first of [640, 832]) for (const key of ['ArrowRight', 'ArrowLeft']) {
          document.querySelector(`.cell[data-at="${key === 'ArrowRight' ? first : first === 640 ? 831 : 959}"]`).focus();
          for (let i = 0; i < 192; i++) {
            document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            const c = document.activeElement.getBoundingClientRect(), p = panel.getBoundingClientRect();
            if (c.bottom > p.top + 1 || c.top < -1) out.add(document.activeElement.dataset.at);
          }
        }
        return [...out];
      });
      assert.deepEqual(hidden, [], `${viewport.width} pixels`);
      // Everything else, with the Tab key.
      await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
      for (let i = 0; i < 28; i++) {
        await page.keyboard.press('Tab');
        const covered = await page.evaluate(() => {
          const e = document.activeElement, panel = document.getElementById('readout'), a = e.getBoundingClientRect(), p = panel.getBoundingClientRect();
          if (e === document.body || e.id === 'file' || panel.contains(e)) return '';
          return a.bottom > p.top + 1 && a.top < p.bottom - 1 && a.right > p.left && a.left < p.right ? e.id || e.textContent : '';
        });
        assert.equal(covered, '', `${viewport.width} pixels, Tab ${i + 1}`);
      }
      await page.context().close();
    }
  },

  async 'a chosen origin leaves the other bytes readable'(open) {
    for (const colorScheme of ['light', 'dark']) {
      const page = await open('', { colorScheme });
      await page.click('#legend [data-o="6"]');
      const worst = await page.evaluate(() => {
        const rgba = s => { const v = s.match(/[\d.]+/g).map(Number); return [v[0], v[1], v[2], v[3] ?? 1]; };
        const over = (top, under, a = top[3]) => [0, 1, 2].map(i => top[i] * a + under[i] * (1 - a));
        const light = c => { const [r, g, b] = c.map(x => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
        const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
        const board = rgba(getComputedStyle(document.getElementById('board')).backgroundColor);
        return [...document.querySelectorAll('#grids .cell:not(.lit)')].map(c => {
          const s = getComputedStyle(c), pad = getComputedStyle(c, '::before'), cell = +s.opacity, back = rgba(pad.backgroundColor);
          const under = over(back, board, back[3] * pad.opacity * cell), ink = over(rgba(s.color), over(back, board, back[3] * pad.opacity), rgba(s.color)[3]);
          return [ratio(over([...ink, 1], board, cell), under), c.dataset.at];
        }).sort((a, b) => a[0] - b[0])[0];
      });
      assert.ok(worst[0] >= 4.5, `${colorScheme}: byte ${worst[1]} has a contrast of ${worst[0].toFixed(2)}`);
    }
  },

  async 'no motion for people who don\'t want it'(open) {
    const page = await open('', { reducedMotion: 'reduce' });
    await page.click('#more');
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  },
};

const start = Date.now(), only = RegExp(process.argv[2] ?? ''), chosen = Object.entries(cases).filter(([n]) => only.test(n));
// Four cases at a time. Three run alone after them: two measure time, and two need the clipboard for themselves.
const alone = ([n]) => /freeze|copy and paste/.test(n), waiting = chosen.filter(c => !alone(c));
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
      console.log('FAILED', name, '\n      ', e.message, ...died.splice(0).map(d => `(the window died: ${d})`));
    }
    done++;
    await Promise.all(contexts.map(c => c.close()));
  }
}
await Promise.all(Array.from({ length: Number(process.env.JOBS ?? 4) }, worker));
waiting.push(...chosen.filter(alone));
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
