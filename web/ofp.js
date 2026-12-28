/* The only file that talks to the WebAssembly module. The page and the test
   program test/ofp.mjs both use it, so the suite tests exactly what the page runs. */

/** Origin of a written byte, in the order of `ofp::Origin`. */
export const ORIGINS = ['empty', 'file', 'card', 'rule', 'marker', 'unknown', 'checksum'];
/** Kinds of refusal, by the numbers of `ofp::ErrorKind`; 100 and 101 come from src/lib.rs. */
export const KINDS = {
  1: 'card', 2: 'version', 3: 'form', 4: 'name', 5: 'twice', 6: 'value', 7: 'missing',
  8: 'profiles', 9: 'noprofile', 10: 'room', 11: 'voltage',
  12: 'forbidden', 13: 'foreign', 14: 'ambiguous', 100: 'utf8', 101: 'long',
};

/** Takes the bytes of ofp.wasm. Each function takes and returns bytes, and never changes its input. */
export async function load(wasm) {
  const { instance: { exports: w } } = await WebAssembly.instantiate(wasm, {});
  const room = { text: w.text_room(), card: w.card_room() };
  // Always a fresh view: the memory may move when it grows.
  const view = (at, length) => new Uint8Array(w.memory.buffer, at, length);
  const refusal = code => ({ ok: false, kind: KINDS[code & 255] ?? 'form', line: code >>> 8 });
  const put = (which, bytes) => {
    if (bytes.length > room[which]) return false;
    view(w[which + '_at'](), bytes.length).set(bytes);
    return true;
  };
  return {
    /** An OFP file and a card in; the new card, and the origin of its 320 bytes, out. */
    write(text, card) {
      if (!put('text', text)) return refusal(101);
      if (!put('card', card)) return refusal(1);
      const code = w.write(text.length, card.length);
      return code ? refusal(code) : { ok: true, card: view(w.card_at(), card.length).slice(), origins: view(w.origins_at(), 320).slice() };
    },
    /** A card in; its OFP file, and how many bytes nobody can explain, out. */
    read(card) {
      if (!put('card', card)) return refusal(1);
      const code = w.read(card.length);
      return code ? refusal(code) : { ok: true, text: view(w.text_at(), w.filled()).slice(), unknown: w.unknown() };
    },
    /** One bit for each block whose checksum fits: XMP header, profile 1, profile 2, EXPO. */
    check: card => put('card', card) ? w.check(card.length) : 0,
  };
}
