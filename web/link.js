/* A file inside a link: page.html#ofp1.CHECKSUM.TEXT

   TEXT is the file as base64url. The part after # stays in the browser, so no server
   ever sees it. CHECKSUM is a CRC-32 of the file: a link that a chat program has cut
   or changed is then refused, and not shown as a shorter file. There is no compression,
   so a small link can't unfold into something huge. */

/** The most bytes that a file in a link may have. Real files have 200 to 3,000. */
export const LINK_BYTES = 16_384;
/** The most lines that the page draws. A text field with many thousand lines can stop a browser for seconds. */
export const TEXT_LINES = 2_000;
export const lineCount = text => { let n = 1; for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++; return n; };
const LONGEST = '#ofp1.'.length + 8 + 1 + Math.ceil(LINK_BYTES * 4 / 3);

function crc32(bytes) {
  let crc = -1;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (~crc >>> 0).toString(16).padStart(8, '0');
}

/** The part of the address from # on, or null if the file is too long for a link. */
export function toHash(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > LINK_BYTES || lineCount(text) > TEXT_LINES) return null;
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  return `#ofp1.${crc32(bytes)}.${btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}`;
}

/** { text }, or { problem } with a sentence, or null if this isn't a link with a file. */
export function fromHash(hash) {
  // Some programs write a second #, a space or capitals. Then the file is lost, but not the hint that there was one.
  if (!/^(%[\da-f]{2}|\W)+ofp\d/i.test(hash.slice(0, 20))) return null;
  // The length comes first, before anything looks at the content.
  if (hash.length > LONGEST) return { problem: 'This link is too long to be an OFP file, so the page didn\'t open it.' };
  if (/^#ofp[02-9]/.test(hash)) return { problem: 'This link has a form that this page doesn\'t know. It may come from a newer version.' };
  const damaged = { problem: 'This link is damaged. A part may be missing. Ask for it again, or for the file itself.' };
  const [, sum, body] = /^#ofp1\.([0-9a-f]{8})\.([\w-]*)$/.exec(hash) ?? [];
  if (!sum) return damaged;
  try {
    const bytes = Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    if (crc32(bytes) !== sum) return damaged;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return lineCount(text) > TEXT_LINES ? { problem: 'This link holds more than 2,000 lines, so it is no OFP file, and the page didn\'t open it.' } : { text };
  } catch {
    return damaged;
  }
}
