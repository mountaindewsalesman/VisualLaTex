#!/usr/bin/env python3
"""Give the Latin Modern web fonts TeX's metrics.

Latin Modern's OpenType kerning has about a hundred pairs that Computer Modern's TFM files do not (Wa, Fn, Ts...),
and its advance widths differ by a few thousandths of an em (and are rounded to thousandths). TeX sets text with the TFM, so this rewrites each
font's advance widths and its 'kern' lookup from the matching TFM (via tftopl, from a TeX installation).

  python3 scripts/tex-metrics.py public/fonts/lm src/tfm-metrics.ts
  python3 scripts/tex-metrics.py --ts src/tfm-metrics.ts     (only the table for texbreak.ts)
"""
import re, subprocess, sys, os
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem
from fontTools.otlLib.builder import buildPairPosGlyphsSubtable, buildLookup, buildValue

TFM = {
    'lmroman5-regular': 'cmr5', 'lmroman6-regular': 'cmr6', 'lmroman7-regular': 'cmr7', 'lmroman8-regular': 'cmr8',
    'lmroman9-regular': 'cmr9', 'lmroman10-regular': 'cmr10', 'lmroman12-regular': 'cmr12', 'lmroman17-regular': 'cmr17',
    'lmroman7-bold': 'cmbx7', 'lmroman8-bold': 'cmbx8', 'lmroman9-bold': 'cmbx9', 'lmroman10-bold': 'cmbx10',
    'lmroman12-bold': 'cmbx12', 'lmroman7-italic': 'cmti7', 'lmroman8-italic': 'cmti8', 'lmroman9-italic': 'cmti9',
    'lmroman10-italic': 'cmti10', 'lmroman12-italic': 'cmti12', 'lmroman10-bolditalic': 'cmbxti10',
    'lmromancaps10-regular': 'cmcsc10', 'lmromanslant10-regular': 'cmsl10', 'lmromanslant12-regular': 'cmsl12',
    'lmmono8-regular': 'cmtt8', 'lmmono9-regular': 'cmtt9', 'lmmono10-regular': 'cmtt10', 'lmmono12-regular': 'cmtt12',
    'lmmono10-italic': 'cmitt10',
}
# OT1 positions that are not their ASCII character
OT1 = {0o013: 'ff', 0o014: 'fi', 0o015: 'fl', 0o016: 'ffi', 0o017: 'ffl', 0o020: 'ı', 0o021: 'ȷ',
       0o042: '”', 0o047: '’', 0o074: '¡', 0o076: '¿', 0o134: '“', 0o140: '‘',
       0o173: '–', 0o174: '—', 0o040: '', 0o136: '\u02c6', 0o137: '\u02d9', 0o175: '\u02dd',
       0o176: '\u02dc'}  # '' : no counterpart (OT1 32 is not the space)
TT_OT1 = {0o013: '↑', 0o014: '↓', 0o015: "'", 0o016: '¡', 0o017: '¿', 0o020: 'ı', 0o021: 'ȷ', 0o040: ''}
LIG = {'ff': 'f_f', 'fi': 'f_i', 'fl': 'f_l', 'ffi': 'f_f_i', 'ffl': 'f_f_l'}


def code(tok):
    a, b = tok.split(None, 1)
    return ord(b) if a == 'C' else int(b, 8)


def read_tfm(name):
    path = subprocess.run(['kpsewhich', name + '.tfm'], capture_output=True, text=True).stdout.strip()
    pl = subprocess.run(['tftopl', path], capture_output=True, text=True).stdout
    widths, kerns, labels = {}, {}, []
    lt = pl[pl.index('(LIGTABLE'):pl.index('(CHARACTER')]
    for line in lt.splitlines():
        line = line.strip()
        m = re.match(r'\(LABEL (C \S|O \d+)\)', line)
        if m:
            labels.append(code(m.group(1)))  # a kern program runs on through later labels until STOP
            continue
        m = re.match(r'\(KRN (C \S|O \d+) R (\S+)\)', line)
        if m:
            for l in labels:
                kerns.setdefault((l, code(m.group(1))), float(m.group(2)))
        if line.startswith('(STOP'):
            labels = []
    for m in re.finditer(r'\(CHARACTER (C \S|O \d+)\s*\n\s*\(CHARWD R (\S+)\)', pl):
        widths[code(m.group(1))] = float(m.group(2))
    return widths, kerns


def glyph(font, c, tt):
    cmap = font.getBestCmap()
    s = (TT_OT1 if tt else OT1).get(c, chr(c))
    if s in LIG:
        return LIG[s] if LIG[s] in font.getGlyphOrder() else None
    return cmap.get(ord(s)) if len(s) == 1 else None  # '' : no Unicode counterpart (OT1 32 is not the space)


def patch(path, tfm):
    font = TTFont(path)
    # at 1000 units an em every advance is off TeX's by up to 0.005pt, which adds up along a line
    if font['head'].unitsPerEm != 10000:
        scale_upem(font, 10000)
    up = font['head'].unitsPerEm
    widths, kerns = read_tfm(tfm)
    tt = tfm.startswith(('cmtt', 'cmitt'))
    hmtx = font['hmtx']
    changed = 0
    for c, w in widths.items():
        g = glyph(font, c, tt)
        if g and g in hmtx.metrics:
            adv, lsb = hmtx.metrics[g]
            new = round(w * up)
            if new != adv:
                hmtx.metrics[g] = (new, lsb)
                changed += 1
    pairs = {}
    for (a, b), k in kerns.items():
        ga, gb = glyph(font, a, tt), glyph(font, b, tt)
        if ga and gb:
            pairs[(ga, gb)] = round(k * up)
    gpos = font['GPOS'].table
    glyph_map = font.getReverseGlyphMap()
    values = {p: (buildValue({'XAdvance': v}), None) for p, v in pairs.items()}
    sub = buildPairPosGlyphsSubtable(values, glyph_map)
    lookup = buildLookup([sub]) if sub else None
    kern_idx = None
    if lookup:
        gpos.LookupList.Lookup.append(lookup)
        gpos.LookupList.LookupCount = len(gpos.LookupList.Lookup)
        kern_idx = len(gpos.LookupList.Lookup) - 1
    for fr in gpos.FeatureList.FeatureRecord:
        if fr.FeatureTag == 'kern':
            fr.Feature.LookupListIndex = [kern_idx] if kern_idx is not None else []
            fr.Feature.LookupCount = len(fr.Feature.LookupListIndex)
    font.save(path)
    print(f'{os.path.basename(path)} <- {tfm}: {changed} advance widths, {len(pairs)} kern pairs')




def lig_kern(name):
    """the lig/kern program of each character: [right, 1 for a ligature (value = result) or 0 for a kern, value]"""
    path = subprocess.run(['kpsewhich', name + '.tfm'], capture_output=True, text=True).stdout.strip()
    pl = subprocess.run(['tftopl', path], capture_output=True, text=True).stdout
    prog, labels = {}, []
    for line in pl[pl.index('(LIGTABLE'):pl.index('(CHARACTER')].splitlines():
        line = line.strip()
        m = re.match(r'\(LABEL (C \S|O \d+)\)', line)
        if m:
            labels.append(code(m.group(1)))
            continue
        m = re.match(r'\(KRN (C \S|O \d+) R (\S+)\)', line) or re.match(r'\(LIG (C \S|O \d+) (C \S|O \d+)\)', line)
        if m:
            right = code(m.group(1))
            op = [right, 0, round(float(m.group(2)), 6)] if line.startswith('(KRN') else [right, 1, code(m.group(2))]
            for l in labels:
                prog.setdefault(l, []).append(op)
        if line.startswith('(STOP'):
            labels = []
    return prog


def heights(name):
    """each character's height and depth (em): {code: (CHARHT, CHARDP)}"""
    path = subprocess.run(['kpsewhich', name + '.tfm'], capture_output=True, text=True).stdout.strip()
    pl = subprocess.run(['tftopl', path], capture_output=True, text=True).stdout
    out = {}
    for m in re.finditer(r'\(CHARACTER (C \S|O \d+)\s*\n((?:\s*\((?:CHARWD|CHARHT|CHARDP|CHARIC) R \S+\)\s*\n?)*)', pl):
        ht = re.search(r'CHARHT R ([-\d.]+)', m.group(2))
        dp = re.search(r'CHARDP R ([-\d.]+)', m.group(2))
        out[code(m.group(1))] = (float(ht.group(1)) if ht else 0.0, float(dp.group(1)) if dp else 0.0)
    return out


def write_ts(out):
    """src/tfm-metrics.ts: character widths, heights and depths (em) and lig/kern programs of the cm fonts, for texbreak.ts"""
    import json
    fonts = {}
    for name in sorted(set(TFM.values()) | {'cmbx5', 'cmbx6'}):
        widths, _ = read_tfm(name)
        hd = heights(name)
        fonts[name] = {'w': [round(widths.get(c, -1), 6) for c in range(128)],
                       'h': [round(hd.get(c, (0, 0))[0], 4) for c in range(128)],
                       'd': [round(hd.get(c, (0, 0))[1], 4) for c in range(128)], 'lk': lig_kern(name)}
    with open(out, 'w') as f:
        f.write('// Generated by scripts/tex-metrics.py from the cm TFM files: do not edit.\n')
        f.write('// Per font: the width of each OT1 character in em (-1: none), its height and depth (em), and its lig/kern program,\n')
        f.write('// a list of [next character, 0 = kern (em) | 1 = ligature (the character it becomes), value].\n')
        f.write('export const TFM_CHARS: Record<string, { w: number[]; h: number[]; d: number[]; lk: Record<number, [number, number, number][]> }> = ')
        f.write(json.dumps(fonts, separators=(',', ':')))
        f.write('\n')
    print('wrote', out)


if __name__ == '__main__':
    if sys.argv[1] == '--ts':
        write_ts(sys.argv[2])
        sys.exit()
    d = sys.argv[1]
    for f in sorted(os.listdir(d)):
        base = f.removesuffix('.woff2')
        if base in TFM:
            patch(os.path.join(d, f), TFM[base])
    if len(sys.argv) > 2:
        write_ts(sys.argv[2])
