/* Characters that nobody can see: controls, marks that turn the direction of writing,
   odd spaces, foreign line ends. A stranger can use them to make a file look different
   from what it says, and a text field quietly changes some of them.

   So the field never holds such a character. It holds a stand-in from the end of Unicode,
   where no letters are. A stand-in has a width, so the page can draw a box around it.
   Whatever leaves the field, to the tool, to the disk or into a link, is the real text again. */

/** Everything without a picture of its own, except the space, the tab and the line feed. The last
    part names signs that Unicode counts as letters or symbols, but that are empty by design. */
const HIDDEN = /[^\P{C}\n\t]|(?! )\p{Z}|\p{Default_Ignorable_Code_Point}|[\u2800\u303F\uFFFC\u{1D159}\u{16FE4}\u{13441}\u{13442}]/gu;
/** One or more stand-ins, for painting. */
export const RUNS = /([\u{F0000}-\u{10FFFF}]+)/u;

const code = c => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
/** The names of all hidden characters in a real text. */
export const hiddenIn = text => (text.match(HIDDEN) ?? []).map(code);
/** A real text with the names in it, for places where nobody types. */
export const spelled = text => text.replace(HIDDEN, c => `‹${code(c)}›`);

export class StandIns {
  /** Starts with a new file, and returns what the field shows for it. */
  open(text) {
    this.of = new Map();
    this.real = new Map();
    // CR LF is how Windows ends a line. If the whole file does it, that is one fact and needs no boxes.
    this.end = text.includes('\r\n') && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n';
    return this.show(this.end === '\n' ? text : text.replaceAll('\r\n', '\n'));
  }
  /** A real text, as the field shows it. Every character gets its own stand-in when it first appears. */
  show(text) {
    return text.replace(HIDDEN, c => {
      if (!this.of.has(c)) {
        const s = String.fromCodePoint(0xF0000 + this.of.size);
        this.of.set(c, s);
        this.real.set(s, c);
      }
      return this.of.get(c);
    });
  }
  /** What the field shows, as the real text. */
  read(shown) {
    return shown.replaceAll('\n', this.end).replace(/[\u{F0000}-\u{10FFFF}]/gu, s => this.real.get(s) ?? s);
  }
  /** The field after typing: its stand-ins stay, and a hidden character that came in gets one. */
  tidy(shown) {
    return shown.replace(HIDDEN, c => this.real.has(c) ? c : this.show(c));
  }
}
