#!/usr/bin/env python3
"""Redraw the ellipsis of the Latin Modern text fonts the way LaTeX sets \\ldots in text:
three periods with a 0.25em kern between them, so U+2026 is as wide as TeX's (1.333em at 10pt).

usage: python3 scripts/lm-ellipsis.py public/fonts/lm   (idempotent; run on pristine fonts or again)"""
import glob, os, sys
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.t2CharStringPen import T2CharStringPen

d = sys.argv[1]
for path in sorted(glob.glob(os.path.join(d, 'lmroman*.woff2'))):
    f = TTFont(path)
    upm = f['head'].unitsPerEm
    gs = f.getGlyphSet()
    wp, _ = f['hmtx']['period']
    pitch = wp + upm // 4
    rec = RecordingPen()
    gs['period'].draw(rec)
    width = 3 * wp + 2 * (upm // 4)
    pen = T2CharStringPen(width, gs)
    for k in range(3):
        rec.replay(TransformPen(pen, (1, 0, 0, 1, k * pitch, 0)))
    cs = pen.getCharString()
    top = f['CFF '].cff.topDictIndex[0]
    top.CharStrings['ellipsis'] = cs
    # keep the CharStrings index consistent
    idx = top.CharStrings.charStringsIndex
    gid = f.getGlyphID('ellipsis')
    cs.private = top.Private
    cs.globalSubrs = top.GlobalSubrs
    idx.items[gid] = cs
    f['hmtx']['ellipsis'] = (width, f['hmtx']['period'][1])
    f.flavor = 'woff2'
    f.save(path)
    print(path, width)
