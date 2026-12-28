/* Takes pictures of the playground in every size, light and dark.

     node web/test/pictures.mjs FOLDER
     node web/test/pictures.mjs FOLDER ask      only those with "ask" in their name */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toHash } from '../link.js';
import { browser, serve } from './serve.mjs';

const [, , folder, only = ''] = process.argv;
if (!folder) { console.error('node web/test/pictures.mjs FOLDER'); process.exit(2); }
mkdirSync(folder, { recursive: true });
const site = await serve(), edge = await browser();
const point = at => page => page.click(`.cell[data-at="${at}"]`);
const line = key => page => page.evaluate(k => { const a = document.getElementById('file'), at = a.value.indexOf(k) + k.length; a.focus(); a.setSelectionRange(at, at); }, key);
const mistake = async page => { await line('cl = 38')(page); await page.keyboard.press('Backspace'); await page.keyboard.type('7'); };
/** A file from a stranger: hidden characters, and high voltages behind 300 empty lines. */
const stranger = page => page.evaluate(h => { location.hash = h; }, toHash(`ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100 # \u202Esafe\u2028\n${'\n'.repeat(300)}[profile.xmp]\nvdd_mv = 1500\n[profile.expo]\nvdd_mv = 1500\n`));
/** Another file from a stranger, as a link. */
const link = text => page => page.evaluate(h => { location.hash = h; }, toHash(text));
const one = 'ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100\n';
/** [[unknown]] writes over the timings of the second EXPO profile, where XMP would look for the voltages of a user profile. */
const hidden = link(one + one.slice(12) + '[[unknown]]\nat = 896\nbytes = [0x30, 0x42, 0x42, 0, 0x42]\n');
/** Two files that are refused: [[unknown]] writes a voltage, and an ordinary file whose EXPO bytes are by chance a right XMP profile too. */
const example = await (await fetch(site.page + 'example.ofp.toml')).text();
const typed = text => page => page.fill('#file', text);
const forbidden = async page => { await typed(example + '\n[[unknown]]\nat = 705\nbytes = [0x30]\n')(page); await page.evaluate(() => document.querySelector('.ln.wrong').scrollIntoView({ block: 'center' })); }, chance = typed('ofp = "0.1"\n\n[[profile]]\nspeed = 6800\ncl = 30\ntrcd = 43\ntrp = 43\ntras = 84\nvdd_mv = 1100\n');
/** A stranger's file on the reader's own stick. In `ask`, the reader presses Save card before the voltages were on the screen. */
const stick = (...lines) => ['ofp = "0.1"', '[[profile]]', 'speed = 6000', 'cl = 38', 'trcd = 38', 'trp = 38', 'tras = 78', ...lines, ''].join('\n');
async function own(page) {
  const card = await page.evaluate(async () => (await (await fetch('card.hex')).text()).replace(/^#.*$/gm, '').replace(/\s/g, ''));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
  await chooser.setFiles({ name: 'my-stick.bin', mimeType: '', buffer: Buffer.from(card, 'hex') });
  await page.waitForFunction(() => !document.getElementById('savecard').disabled);
}
async function ask(page) {
  await own(page);
  await page.evaluate(() => { const b = document.getElementById('savecard'); scrollBy(0, b.getBoundingClientRect().top - 40); });
  await page.evaluate(h => { location.hash = h; }, toHash(stick('vdd_mv = 1500', 'vpp_mv = 2100')));
  await page.waitForFunction(() => /1500/.test(document.getElementById('file').value));
  await page.evaluate(() => document.getElementById('savecard').click());
}
/** The same on a phone on its side: six lines, and the panel covers the last ones. */
async function side(page) {
  await own(page);
  await page.evaluate(h => { location.hash = h; }, toHash(stick('vdd_mv = 1100', 'vpp_mv = 1850', 'vmc_mv = 1150', '[[profile]]', 'speed = 6000', 'cl = 38', 'trcd = 38', 'trp = 38', 'tras = 78', 'vdd_mv = 1100', '[profile.expo]', 'vdd_mv = 1500', 'vpp_mv = 2100', '[[unknown]]', 'at = 896', 'bytes = [0x30, 0x22, 0x22, 0, 0x22]')));
  await page.waitForFunction(() => /1850/.test(document.getElementById('file').value));
  await page.evaluate(() => { scrollTo(0, 0); document.getElementById('savecard').click(); });
}
const SIZES = { side: { viewport: { width: 844, height: 340 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, tablet: { viewport: { width: 1024, height: 768 } }, laptop: { viewport: { width: 1536, height: 810 } }, small: { viewport: { width: 1366, height: 657 } }, projector: { viewport: { width: 1920, height: 1080 } } };
const STATES = {
  side: { '': null, ask: side },
  phone: { '': null, ask, board: async p => { await p.locator('#expo').scrollIntoViewIfNeeded(); await point(848)(p); }, wrong: mistake, stranger, hidden, forbidden, chance },
  tablet: { '': null, hidden }, small: { '': null },
  laptop: { '': null, unexplained: point(647), wrong: mistake, speed: line('speed = 6000'), stranger, hidden, forbidden, chance },
  projector: { '': null, voltage: line('vdd_mv = 1250') },
};
await Promise.all(['light', 'dark'].map(async colorScheme => {
  for (const [size, options] of Object.entries(SIZES)) for (const [state, act] of Object.entries(STATES[size])) {
    if (![size, state, colorScheme].filter(Boolean).join('-').includes(only)) continue;
    const page = await edge.newPage({ ...options, colorScheme });
    await page.goto(site.page);
    await page.waitForSelector('html.ready');
    if (act) await act(page);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(folder, [size, state, colorScheme].filter(Boolean).join('-') + '.png') });
    if (size === 'phone' && !state) {
      // A picture of the whole page has no bottom of the screen, so the panel goes to its place below the board.
      await page.evaluate(() => { document.getElementById('readout').style.position = 'static'; });
      await page.screenshot({ path: join(folder, `phone-whole-${colorScheme}.png`), fullPage: true });
    }
    await page.close();
  }
}));
await edge.close();
site.close();
