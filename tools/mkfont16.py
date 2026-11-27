# mkfont16.py -- the 16 x 16 letters of the Web version -> ../js/font16.js      python3 tools/mkfont16.py
#   source: GNU Unifont JP 15.x (SIL OFL 1.1 / GPL-2+ with the font embedding exception).
#           its kana come from the public domain izmg16 font.
#   one MZ letter cell = 16 x 16 dots of the 640 x 400 screen.
#     20h..7Eh  Unifont's 8 x 16 ASCII, doubled sideways (the MZ's wide letters)
#     A1h..DFh  the full width kana of the same letter, strokes made 2 dots wide
#     90h, 95h..9Fh  box lines (2 dots thick through the middle), drawn here
import os, sys, unicodedata
from PIL import Image, ImageDraw, ImageFont

FONT = sys.argv[1] if len(sys.argv) > 1 else '/usr/share/fonts/opentype/unifont/unifont_jp.otf'
HERE = os.path.dirname(os.path.abspath(__file__))
f = ImageFont.truetype(FONT, 16)

def bits(ch, w):
    im = Image.new('L', (w, 16), 0)
    ImageDraw.Draw(im).text((0, 0), ch, font=f, fill=255)
    return [[im.getpixel((x, y)) > 127 for x in range(w)] for y in range(16)]

glyph = [[0] * 16 for _ in range(256)]
def put(code, rows):
    glyph[code] = [sum((1 << (15 - x)) for x in range(16) if r[x]) for r in rows]

for c in range(0x20, 0x7F):
    b = bits(chr(c), 8)
    put(c, [[r[x // 2] for x in range(16)] for r in b])

for c in range(0xA1, 0xE0):
    ch = {0xDE: '\u309B', 0xDF: '\u309C'}.get(c) or unicodedata.normalize('NFKC', chr(0xFF61 + c - 0xA1))   # not the combining marks
    b = bits(ch, 16)
    put(c, [[r[x] or (x > 0 and r[x - 1]) for x in range(16)] for r in b])   # thicken sideways

L, R, U, D = 1, 2, 4, 8
BOX = {0x90: L | R, 0x9B: L | R, 0x9A: U | D, 0x97: R | D, 0x95: L | D, 0x98: R | U, 0x96: L | U,
       0x9F: U | D | R, 0x9E: U | D | L, 0x99: L | R | U | D, 0x9C: L | R | U, 0x9D: L | R | D}
for c, m in BOX.items():
    rows = []
    for y in range(16):
        r = [False] * 16
        if (m & U and y <= 8) or (m & D and y >= 7):
            r[7] = r[8] = True
        if y in (7, 8):
            for x in range(16):
                if (m & L and x <= 8) or (m & R and x >= 7): r[x] = True
        rows.append(r)
    put(c, rows)

hexs = ''.join('%04x' % v for g in glyph for v in g)
out = """// font16.js -- the 16 x 16 letters of the Web version (made by tools/mkfont16.py)
//   from GNU Unifont JP (SIL Open Font License 1.1; the kana come from the public domain izmg16). see FONT_LICENSE.txt
(function (g) {
  'use strict';
  const hex = '%s';
  const f = new Uint16Array(4096);
  for (let i = 0; i < 4096; i++) f[i] = parseInt(hex.substr(i * 4, 4), 16);
  g.MZFONT16 = f;
  if (typeof module !== 'undefined' && module.exports) module.exports = { MZFONT16: f };
})(typeof globalThis !== 'undefined' ? globalThis : this);
""" % hexs
open(os.path.join(HERE, '..', 'js', 'font16.js'), 'w').write(out)
print('font16.js', sum(1 for g in glyph if any(g)), 'letters')
