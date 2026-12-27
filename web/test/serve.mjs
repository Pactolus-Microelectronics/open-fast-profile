/* Serves web/dist the way GitHub Pages does: below a folder, with plain file types.
   Also starts an installed browser. Used by browser.mjs and pictures.mjs. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff: 'font/woff', wasm: 'application/wasm' };
const DIST = new URL('../dist/', import.meta.url);

export async function serve() {
  const server = createServer(async (request, response) => {
    const name = /^\/open-fast-profile\/([\w.-]*)$/.exec(request.url.split('?')[0])?.[1];
    try {
      const body = await readFile(new URL(name || (name === '' ? 'index.html' : 'nothing'), DIST));
      response.writeHead(200, { 'content-type': TYPES[(name || 'index.html').split('.').pop()] ?? 'text/plain' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { page: `http://127.0.0.1:${server.address().port}/open-fast-profile/`, close: () => server.close() };
}

export async function browser() {
  for (const channel of process.env.BROWSER ? [process.env.BROWSER] : ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel }); } catch { /* try the next one */ }
  }
  throw new Error('Neither Edge nor Chrome is installed. BROWSER can name another channel of Playwright.');
}
