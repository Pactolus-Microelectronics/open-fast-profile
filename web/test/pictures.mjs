/* Takes pictures of the playground in every size, light and dark.

     node web/test/pictures.mjs FOLDER */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toHash } from '../link.js';
import { browser, serve } from './serve.mjs';

const folder = process.argv[2];
if (!folder) { console.error('node web/test/pictures.mjs FOLDER'); process.exit(2); }
mkdirSync(folder, { recursive: true });
const site = await serve(), edge = await browser();
const point = at => page => page.click(`.cell[data-at="${at}"]`);
const line = key => page => page.evaluate(k => { const a = document.getElementById('file'), at = a.value.indexOf(k) + k.length; a.focus(); a.setSelectionRange(at, at); }, key);
const mistake = async page => { await line('cl = 38')(page); await page.keyboard.press('Backspace'); await page.keyboard.type('7'); };
/** A file from a stranger: hidden characters, and high voltages behind 300 empty lines. */
const stranger = page => page.evaluate(h => { location.hash = h; }, toHash(`ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1100 # \u202Esafe\u2028\n${'\n'.repeat(300)}[profile.xmp]\nvdd_mv = 1500\n[profile.expo]\nvdd_mv = 1500\n`));
/** A file that tries to hide its voltages: both profiles look absent, and a third one stands where nobody looks. */
const hidden = page => page.evaluate(h => { location.hash = h; }, toHash('ofp = "0.1"\n[[profile]]\nspeed = 6000\ncl = 38\ntrcd = 38\ntrp = 38\ntras = 78\nvdd_mv = 1500\n[[unknown]]\nat = 709\nbytes = [0, 0]\n[[unknown]]\nat = 846\nbytes = [0, 0]\n[[unknown]]\nat = 896\nbytes = [0x30, 0x42, 0x42, 0, 0x42]\n'));
const SIZES = { phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, tablet: { viewport: { width: 1024, height: 768 } }, laptop: { viewport: { width: 1536, height: 810 } }, small: { viewport: { width: 1366, height: 657 } }, projector: { viewport: { width: 1920, height: 1080 } } };
const STATES = {
  phone: { '': null, board: async p => { await p.locator('#expo').scrollIntoViewIfNeeded(); await point(848)(p); }, wrong: mistake, stranger, hidden },
  tablet: { '': null, hidden }, small: { '': null },
  laptop: { '': null, unexplained: point(647), wrong: mistake, speed: line('speed = 6000'), stranger, hidden },
  projector: { '': null, voltage: line('vdd_mv = 1250') },
};
await Promise.all(['light', 'dark'].map(async colorScheme => {
  for (const [size, options] of Object.entries(SIZES)) for (const [state, act] of Object.entries(STATES[size])) {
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
