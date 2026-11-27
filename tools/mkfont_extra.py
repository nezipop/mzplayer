# mkfont_extra.py -- add the MZ letters that Unifont does not have to ../js/font16.js (run after mkfont16.py)
#     python3 tools/mkfont_extra.py
#   Every shape here is drawn by this script (lines, arrows, card marks ...); which symbol goes to which code follows the
#   MZ-2000 manual's table (figure 2-20).  The dots are our own, not copied from the Sharp character ROM.
#   The reversed letters (92h, A0h, E0h-FEh) are the built-in letters with black and white swapped.
import os, re
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, '..', 'js', 'font16.js')
src = open(PATH).read()
hexs = re.search(r"const hex = '([0-9a-f]+)'", src).group(1)
glyph = [[int(hexs[(c * 16 + y) * 4:(c * 16 + y) * 4 + 4], 16) for y in range(16)] for c in range(256)]

def from_img(im):
    return [sum(1 << (15 - x) for x in range(16) if im.getpixel((x, y)) > 127) for y in range(16)]
def canvas():
    im = Image.new('L', (16, 16), 0)
    return im, ImageDraw.Draw(im)
def put(code, rows): glyph[code] = rows

# ---- lines: thin = 2 dots (x 7-8 / y 7-8), thick = 4 dots (y 6-9), double = two thin lines (x 4-5 and 10-11) ----
#   they reach the cell edges so that neighbours join
def lines(v=None, h=None, vpart='UD', hpart='LR'):
    im, d = canvas()
    y0, y1 = (0, 8) if 'U' in vpart and 'D' not in vpart else (7, 15) if 'D' in vpart and 'U' not in vpart else (0, 15)
    if v == 'thin': d.rectangle([7, y0, 8, y1], fill=255)
    if v == 'double': d.rectangle([4, y0, 5, y1], fill=255); d.rectangle([10, y0, 11, y1], fill=255)
    x0, x1 = (0, 8) if hpart == 'L' else (7, 15) if hpart == 'R' else (0, 15)
    if h == 'thin': d.rectangle([x0, 7, x1, 8], fill=255)
    if h == 'thick': d.rectangle([x0, 6, x1, 9], fill=255)
    return from_img(im)
put(0x80, lines(v='double'))                       # double vertical
put(0x89, lines(v='thin', h='thick', hpart='R'))   # vertical, thick stub to the right
put(0x8A, lines(v='thin', h='thick', hpart='L'))   # vertical, thick stub to the left
put(0x8B, lines(v='double', vpart='D', h='thin'))  # horizontal, double line down
put(0x8C, lines(v='double', vpart='U', h='thin'))  # horizontal, double line up
put(0x8D, lines(v='double', h='thick'))            # double vertical, thick horizontal
put(0x8E, lines(v='thin', h='thick'))              # vertical, thick horizontal
put(0x8F, lines(v='double', h='thin'))             # double vertical, thin horizontal

# ---- arrows ----
def arrow(direction, hollow):
    im, d = canvas()
    # an arrow pointing down, then turned
    if hollow:
        pts = [(5, 1), (10, 1), (10, 7), (14, 7), (7, 14), (8, 14), (1, 7), (5, 7)]
        d.polygon(pts, outline=255)
        d.line([(5, 1), (5, 7)], fill=255); d.line([(10, 1), (10, 7)], fill=255)
    else:
        d.rectangle([7, 1, 8, 13], fill=255)
        d.polygon([(2, 8), (13, 8), (8, 14), (7, 14)], fill=255)
    rot = {'down': 0, 'up': 180, 'right': 90, 'left': 270}[direction]
    im = im.rotate(rot)
    return from_img(im)
put(0x01, arrow('down', True)); put(0x02, arrow('up', True)); put(0x03, arrow('right', True)); put(0x04, arrow('left', True))
put(0x81, arrow('down', False)); put(0x82, arrow('up', False)); put(0x83, arrow('right', False)); put(0x84, arrow('left', False))
im, d = canvas()                                   # 7Fh: a bent arrow (down, then to the left)
d.rectangle([10, 1, 11, 10], fill=255); d.rectangle([4, 9, 11, 10], fill=255); d.polygon([(1, 9), (5, 5), (5, 14)], fill=255)
put(0x7F, from_img(im))

# ---- boxed letters: 05h HOME, 06h CLR ----
def boxed(letter_rows):
    im, d = canvas()
    d.rectangle([1, 1, 14, 14], outline=255)
    for y, row in enumerate(letter_rows):
        for x, ch in enumerate(row):
            if ch == '#': d.point((4 + x, 4 + y), fill=255)
    return from_img(im)
put(0x05, boxed(['#    #', '#    #', '######', '#    #', '#    #', '#    #', '#    #', '#    #']))
put(0x06, boxed([' #### ', '#    #', '#     ', '#     ', '#     ', '#     ', '#    #', ' #### ']))

# ---- blocks ----
put(0x1E, [0xffff] * 16)
put(0x1F, [0xcccc if (y // 2) % 2 == 0 else 0x3333 for y in range(16)])

# ---- card marks ----
im, d = canvas()                                   # 85h spade
d.polygon([(7, 1), (8, 1), (14, 8), (13, 11), (8, 9), (7, 9), (2, 11), (1, 8)], fill=255); d.rectangle([7, 8, 8, 14], fill=255); d.rectangle([4, 14, 11, 14], fill=255)
put(0x85, from_img(im))
im, d = canvas()                                   # 86h heart
d.ellipse([1, 2, 8, 9], fill=255); d.ellipse([7, 2, 14, 9], fill=255); d.polygon([(1, 6), (14, 6), (8, 14), (7, 14)], fill=255)
put(0x86, from_img(im))
im, d = canvas()                                   # 87h diamond
d.polygon([(7, 1), (8, 1), (14, 7), (14, 8), (8, 14), (7, 14), (1, 8), (1, 7)], fill=255)
put(0x87, from_img(im))
im, d = canvas()                                   # 88h club
d.ellipse([5, 1, 10, 6], fill=255); d.ellipse([1, 5, 6, 10], fill=255); d.ellipse([9, 5, 14, 10], fill=255); d.rectangle([7, 6, 8, 14], fill=255); d.rectangle([4, 14, 11, 14], fill=255)
put(0x88, from_img(im))

# ---- others ----
im, d = canvas()                                   # 91h yen
d.line([(2, 1), (7, 7)], fill=255, width=2); d.line([(13, 1), (8, 7)], fill=255, width=2)
d.rectangle([7, 7, 8, 14], fill=255); d.rectangle([3, 8, 12, 8], fill=255); d.rectangle([3, 11, 12, 11], fill=255)
put(0x91, from_img(im))
im, d = canvas(); d.ellipse([2, 2, 13, 13], fill=255); put(0x93, from_img(im))        # filled circle
im, d = canvas(); d.ellipse([2, 2, 13, 13], outline=255); d.ellipse([3, 3, 12, 12], outline=255); put(0x94, from_img(im))   # circle
im, d = canvas()                                   # FFh pi
d.rectangle([2, 4, 14, 5], fill=255); d.rectangle([5, 5, 6, 13], fill=255); d.rectangle([10, 5, 11, 12], fill=255); d.point((12, 13), fill=255); d.point((4, 13), fill=255)
put(0xFF, from_img(im))

# ---- reversed letters ----
REV = {0x92: 'U', 0xA0: 'V', 0xA4: 'W', 0xA5: 'X', 0xB0: 'Y', 0xE0: 'Z'}   # A4h, A5h, B0h: not 、・ー on the MZ
for i, ch in enumerate('ABCDEFGHIJKLMNO'): REV[0xE1 + i] = ch
for i, ch in enumerate('0123456789'): REV[0xF0 + i] = ch
for i, ch in enumerate('PQRST'): REV[0xFA + i] = ch
for code, ch in REV.items(): put(code, [(~v) & 0xffff for v in glyph[ord(ch)]])

hexs = ''.join('%04x' % v for g in glyph for v in g)
src = re.sub(r"const hex = '[0-9a-f]+'", "const hex = '%s'" % hexs, src)
if 'mkfont_extra' not in src:
    src = src.replace("see FONT_LICENSE.txt\n", "see FONT_LICENSE.txt\n//   plus our own symbols, lines and reversed letters (tools/mkfont_extra.py)\n", 1)
open(PATH, 'w').write(src)
print('font16.js: symbols added')
