# The playground

One page that shows an OFP file and the 320 bytes that it becomes. It is plain HTML, CSS and
JavaScript. The bytes come from `rust/`, built as WebAssembly.

```
rustup target add wasm32-unknown-unknown
bash web/build.sh                                  # makes web/dist
python -m http.server 8000 --directory web/dist    # then open http://localhost:8000
```

## Tests

```
python suite/run.py -- node web/test/ofp.mjs       # the WebAssembly passes the whole suite
node web/test/map.mjs                              # the page knows which line makes which byte
node web/test/words.mjs                            # what the page says about a byte agrees with SPEC.md
npm ci --prefix web                                # once, for the next line
node web/test/browser.mjs                          # the page itself, in Edge or Chrome
```

The browser test needs Edge or Chrome on the computer. It uses `ofp.py` to know which bytes are right.
On a busy computer, `JOBS=2` in front of it opens fewer windows at a time.
`node web/test/pictures.mjs FOLDER` takes pictures of every size, light and dark.

## Files

| File | What it does |
|---|---|
| `src/lib.rs` | Gives the page three functions of `rust/`: write, read and check. The page passes lengths, never addresses. |
| `ofp.js` | Calls them, and turns their error numbers into kinds and lines. |
| `fields.js` | The fields of both formats, and which line of a file reaches which byte. |
| `explain.js` | The sentences about lines, bytes and mistakes. |
| `hidden.js` | Hidden characters: a visible stand-in for each one in the text field, and back to the real text. |
| `link.js` | The file as a link, and back. |
| `traces.js` | Draws the copper from a line to its bytes. |
| `app.js` | Everything that reacts to the reader. |
| `type/routed.py` | Draws the typeface. Run it only after a change to the letters. |

## Links

`#ofp1.<CRC-32 of the file>.<the file in base64url>`. A browser doesn't send the part after `#` to a server.
A link can come from anybody, so the page treats it as text and nothing else: it never makes HTML from it,
and the Content-Security-Policy in `index.html` forbids that too. A link holds at most 16,384 bytes and
2,000 lines. A longer or damaged link gives a sentence, and the page keeps its file.

A file can look different from what it says. So every hidden character has a box, and the lines above the
board, such as `XMP 1: 6000 MT/s, CL 38, VDD 1.25 V`, are read from the bytes and not from the text. They look
at every place where a profile can stand, also if the card says that none is there, and they count the bytes
that `[[unknown]]` writes. `test/attacks.mjs` holds files that try to hide a voltage from them.

The files in `web/dist` become public. `build.sh` therefore stops if one of them names a folder of your computer.
