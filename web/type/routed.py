#!/usr/bin/env python3
"""Draws the typeface of the playground, "OFP Routed".

  pip install fonttools
  python web/type/routed.py        writes web/routed-400.woff and web/routed-700.woff

Copper on a circuit board runs horizontal, vertical or at 45 degrees. So do these
letters. Each one is a few lines on a grid that is 4 wide and 6 high, drawn with a
round pen, the way a circuit board program draws its text. All of it is ours, so the
page needs no font from anywhere else. The two .woff files are in the repository;
nobody needs to run this unless a letter changes.
"""
import math
import pathlib

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

U = 114          # one step of the grid, in 1/1000 of the font size
WIDE = 640       # every letter takes the same room, so columns line up
PEN = {400: 98, 700: 146}

# "x,y x,y" is one line of the pen, ";" lifts it. A single point is a dot.
GLYPHS = {
    "0": "1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0; 2,2.6 2,3.4",
    "1": ".7,4.7 2,6 2,0; .6,0 3.4,0",
    "2": "0,5 1,6 3,6 4,5 4,4 0,0 4,0",
    "3": "0,5 1,6 3,6 4,5 4,4.1 3,3.1 4,2.1 4,1 3,0 1,0 0,1; 1.4,3.1 3,3.1",
    "4": "3.1,0 3.1,6 0,2.9 0,1.8 4,1.8",
    "5": "3.8,6 .2,6 .2,3.5 3,3.5 4,2.5 4,1 3,0 1,0 0,1",
    "6": "3.8,5.2 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2.5 3,3.5 0,3.5",
    "7": "0,6 4,6 4,4.8 1.6,2.4 1.6,0",
    "8": "1,3.1 0,4.1 0,5 1,6 3,6 4,5 4,4.1 3,3.1 1,3.1 0,2.1 0,1 1,0 3,0 4,1 4,2.1 3,3.1",
    "9": ".2,.8 1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,3.5 1,2.5 4,2.5",
    "A": "0,0 0,4 2,6 4,4 4,0; 0,2 4,2",
    "B": "0,0 0,6 3,6 4,5 4,4.1 3,3.1 0,3.1; 3,3.1 4,2.1 4,1 3,0 0,0",
    "C": "4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1",
    "D": "0,0 0,6 2.4,6 4,4.4 4,1.6 2.4,0 0,0",
    "E": "4,6 0,6 0,0 4,0; 0,3.1 3.2,3.1",
    "F": "4,6 0,6 0,0; 0,3 3.2,3",
    "G": "4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2.8 2.2,2.8",
    "H": "0,0 0,6; 4,0 4,6; 0,3.1 4,3.1",
    "I": ".6,6 3.4,6; 2,6 2,0; .6,0 3.4,0",
    "J": "1.6,6 4,6 4,1 3,0 1,0 0,1",
    "K": "0,0 0,6; 4,6 1,3 4,0; 0,3 1,3",
    "L": "0,6 0,0 4,0",
    "M": "0,0 0,6 2,4 4,6 4,0",
    "N": "0,0 0,6; 0,5 4,1; 4,0 4,6",
    "O": "1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0",
    "P": "0,0 0,6 3,6 4,5 4,3.8 3,2.8 0,2.8",
    "Q": "1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0; 2.4,1.6 4.2,-.2",
    "R": "0,0 0,6 3,6 4,5 4,3.8 3,2.8 0,2.8; 2,2.8 4,.8 4,0",
    "S": "4,5 3,6 1,6 0,5 0,4.1 1,3.1 3,3.1 4,2.1 4,1 3,0 1,0 0,1",
    "T": "0,6 4,6; 2,6 2,0",
    "U": "0,6 0,1 1,0 3,0 4,1 4,6",
    "V": "0,6 0,2 2,0 4,2 4,6",
    "W": "0,6 0,0 2,2 4,0 4,6",
    "X": "0,6 0,5 4,1 4,0; 4,6 4,5 0,1 0,0",
    "Y": "0,6 0,5 2,3 4,5 4,6; 2,3 2,0",
    "Z": "0,6 4,6 4,5 0,1 0,0 4,0",
    "a": ".5,4.5 3,4.5 4,3.5 4,0; 4,2.7 .9,2.7 0,1.8 0,.9 .9,0 2.6,0 4,1.4",
    "b": "0,6.3 0,0; 0,3.1 1.4,4.5 3,4.5 4,3.5 4,1 3,0 1.4,0 0,1.4",
    "c": "4,3.6 3.1,4.5 1,4.5 0,3.5 0,1 1,0 3.1,0 4,.9",
    "d": "4,6.3 4,0; 4,3.1 2.6,4.5 1,4.5 0,3.5 0,1 1,0 2.6,0 4,1.4",
    "e": "0,2.3 4,2.3 4,3.5 3,4.5 1,4.5 0,3.5 0,1 1,0 3.2,0 3.9,.7",
    "f": "3.8,6.3 2.4,6.3 1.4,5.3 1.4,0; 0,4.2 3.4,4.2",
    "g": "4,4.5 4,-.8 3,-1.8 .6,-1.8; 4,3.1 2.6,4.5 1,4.5 0,3.5 0,1 1,0 2.6,0 4,1.4",
    "h": "0,6.3 0,0; 0,3.1 1.4,4.5 3,4.5 4,3.5 4,0",
    "i": ".6,4.5 2,4.5 2,0; .5,0 3.5,0; 1.95,6.3 2.05,6.3",
    "j": "1,4.5 2.8,4.5 2.8,-.8 1.8,-1.8 .5,-1.8; 2.75,6.3 2.85,6.3",
    "k": "0,6.3 0,0; 3.6,4.5 1.3,2.2 3.5,0; 0,2.2 1.3,2.2",
    "l": ".6,6.3 2,6.3 2,1 3,0 3.7,0",
    "m": "0,0 0,4.5; 0,3.7 .8,4.5 1.2,4.5 2,3.7 2,0; 2,3.7 2.8,4.5 3.2,4.5 4,3.7 4,0",
    "n": "0,0 0,4.5; 0,3.1 1.4,4.5 3,4.5 4,3.5 4,0",
    "o": "1,0 3,0 4,1 4,3.5 3,4.5 1,4.5 0,3.5 0,1 1,0",
    "p": "0,-1.8 0,4.5; 0,3.1 1.4,4.5 3,4.5 4,3.5 4,1 3,0 1.4,0 0,1.4",
    "q": "4,-1.8 4,4.5; 4,3.1 2.6,4.5 1,4.5 0,3.5 0,1 1,0 2.6,0 4,1.4",
    "r": ".4,0 .4,4.5; .4,2.9 2,4.5 3.2,4.5 3.9,3.8",
    "s": "3.8,3.8 3.1,4.5 .9,4.5 0,3.6 0,3.2 .9,2.3 3.1,2.3 4,1.4 4,.9 3.1,0 .9,0 .1,.8",
    "t": "1.4,6 1.4,1 2.4,0 3.8,0; 0,4.5 3.6,4.5",
    "u": "0,4.5 0,1 1,0 2.6,0 4,1.4; 4,4.5 4,0",
    "v": "0,4.5 0,2 2,0 4,2 4,4.5",
    "w": "0,4.5 0,.8 .8,0 1.2,0 2,.8 2,3.4; 2,.8 2.8,0 3.2,0 4,.8 4,4.5",
    "x": "0,4.5 0,4.25 4,.25 4,0; 4,4.5 4,4.25 0,.25 0,0",
    "y": "0,4.5 0,1 1,0 2.6,0 4,1.4; 4,4.5 4,-.8 3,-1.8 .6,-1.8",
    "z": "0,4.5 4,4.5 4,4 0,0 4,0",
    " ": "",
    "!": "2,6 2,2; 1.95,0 2.05,0",
    '"': "1.1,6.2 1.1,4.6; 2.9,6.2 2.9,4.6",
    "#": "1.1,.4 1.1,5.6; 2.9,.4 2.9,5.6; 0,2 4,2; 0,4 4,4",
    "$": "4,5 3,6 1,6 0,5 0,4.1 1,3.1 3,3.1 4,2.1 4,1 3,0 1,0 0,1; 2,6.9 2,-.9",
    "%": "0,1 4,5; .5,5.3 .6,5.3; 3.4,.7 3.5,.7",
    "&": "4,0 .5,3.5 .5,5.2 1.3,6 2,6 2.8,5.2 2.8,4.4 0,1.6 0,1 1,0 2,0 4,2",
    "'": "2,6.2 2,4.6",
    "(": "3,6.8 1.6,5.4 1.6,.4 3,-1",
    ")": "1,6.8 2.4,5.4 2.4,.4 1,-1",
    "*": "2,5.1 2,1.9; .8,4.7 3.2,2.3; 3.2,4.7 .8,2.3",
    "+": "2,1.2 2,4.8; .2,3 3.8,3",
    ",": "2.2,.2 2.2,-.2 1.4,-1",
    "-": ".5,2.6 3.5,2.6",
    ".": "1.95,0 2.05,0",
    "/": "0,-.8 0,1 4,5 4,6.8",
    ":": "1.95,.3 2.05,.3; 1.95,3.9 2.05,3.9",
    ";": "2.2,.2 2.2,-.2 1.4,-1; 2.15,3.9 2.25,3.9",
    "<": "3.4,5.2 1.2,3 3.4,.8",
    "=": ".2,2 3.8,2; .2,4 3.8,4",
    ">": ".6,5.2 2.8,3 .6,.8",
    "?": "0,5 1,6 3,6 4,5 4,4.2 2,2.2 2,1.8; 1.95,0 2.05,0",
    "@": "4,0 1,0 0,1 0,5 1,6 3,6 4,5 4,2 2,2 2,3.9 4,3.9",
    "[": "3,6.8 1.4,6.8 1.4,-1 3,-1",
    "\\": "4,-.8 4,1 0,5 0,6.8",
    "]": "1,6.8 2.6,6.8 2.6,-1 1,-1",
    "^": ".6,4.6 2,6 3.4,4.6",
    "_": "0,-.9 4,-.9",
    "`": "1.4,6.4 2.4,5.4",
    "{": "3.2,6.8 2.6,6.8 1.8,6 1.8,3.7 1,2.9 1.8,2.1 1.8,-.2 2.6,-1 3.2,-1",
    "|": "2,6.8 2,-1",
    "}": ".8,6.8 1.4,6.8 2.2,6 2.2,3.7 3,2.9 2.2,2.1 2.2,-.2 1.4,-1 .8,-1",
    "~": "0,2.4 1,3.4 1.5,3.4 2.5,2.4 3,2.4 4,3.4",
    "\u00d7": ".6,1.6 3.4,4.4; 3.4,1.6 .6,4.4",   # multiplication sign
    "\u2212": ".2,3 3.8,3",                       # minus
}


def pen_line(pen, a, b, r):
    """One straight stroke with round ends, as a closed outline that runs clockwise."""
    turn = math.atan2(b[1] - a[1], b[0] - a[0])
    around = [(b, turn + math.pi / 2 - i * math.pi / 8) for i in range(9)] + [(a, turn - math.pi / 2 - i * math.pi / 8) for i in range(9)]
    points = [(round(c[0] + r * math.cos(t)), round(c[1] + r * math.sin(t))) for c, t in around]
    pen.moveTo(points[0])
    for p in points[1:]:
        pen.lineTo(p)
    pen.closePath()


def glyph(drawing, r):
    pen = TTGlyphPen(None)
    for line in filter(None, (s.split() for s in drawing.split(";"))):
        dots = [((WIDE - 4 * U) / 2 + float(x) * U, float(y) * U) for x, y in (p.split(",") for p in line)]
        for a, b in zip(dots, dots[1:]):
            pen_line(pen, a, b, r)
    return pen.glyph()


def build(weight, path):
    names = {c: f"uni{ord(c):04X}" for c in GLYPHS}
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder([".notdef", *names.values()])
    fb.setupCharacterMap({ord(c): n for c, n in names.items()})
    r = PEN[weight] / 2
    glyphs = {names[c]: glyph(d, r) for c, d in GLYPHS.items()}
    glyphs[".notdef"] = glyph("0,0 4,0 4,6 0,6 0,0", r)
    for g in glyphs.values():
        if g.numberOfContours > 0:
            g.flags[0] |= 0x40  # the strokes of a letter overlap, and that is meant
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics({n: (WIDE, glyphs[n].xMin if glyphs[n].numberOfContours else 0) for n in glyphs})
    fb.setupHorizontalHeader(ascent=950, descent=-250)
    style = "Bold" if weight == 700 else "Regular"
    fb.setupNameTable({"familyName": "OFP Routed", "styleName": style, "copyright": "Copyright 2026 Pactolus Microelectronics. Apache License 2.0."})
    fb.setupOS2(usWeightClass=weight, sTypoAscender=950, sTypoDescender=-250, usWinAscent=950, usWinDescent=250, sxHeight=round(4.5 * U), sCapHeight=6 * U)
    fb.setupPost(isFixedPitch=1)
    fb.font["head"].created = fb.font["head"].modified = 0  # the same input always gives the same file
    fb.font.recalcTimestamp = False
    fb.font.flavor = "woff"
    fb.save(path)
    print(path.name, path.stat().st_size, "bytes")


if __name__ == "__main__":
    for w in PEN:
        build(w, pathlib.Path(__file__).resolve().parent.parent / f"routed-{w}.woff")
