import { describe, it, expect } from 'vitest'
import { alignRows, rowTags } from '../src/display'
import { toLatex, DEFAULT_SETTINGS } from '../src/latex-export'
import { fromLatex } from '../src/latex-import'

describe('display rows and numbers', () => {
  it('splits an alignment at its top-level \\\\', () => {
    expect(alignRows('\\begin{aligned}a&=b\\\\c&=\\frac{1}{2}\\\\[3pt]\\begin{matrix}1\\\\2\\end{matrix}\\end{aligned}')).toEqual([
      'a&=b',
      'c&=\\frac{1}{2}',
      '\\begin{matrix}1\\\\2\\end{matrix}',
    ])
    expect(alignRows('\\begin{aligned}a\\\\b\\\\\\end{aligned}')).toEqual(['a', 'b'])
  })
  it('numbers rows as amsmath does', () => {
    const tex = '\\begin{aligned}a&=b\\notag\\\\c&=d\\tag{x}\\\\e&=f\\end{aligned}'
    expect(rowTags(tex, 'align', true, false)).toEqual([null, '(x)', ''])
    expect(rowTags(tex, 'align', false, false)).toEqual([null, '(x)', null])
    expect(rowTags('\\begin{gathered}a\\\\b\\\\c\\end{gathered}', 'multline', true, false)).toEqual([null, null, ''])
    expect(rowTags('\\begin{gathered}a\\\\b\\end{gathered}', 'multline', true, true)).toEqual(['', null])
    expect(rowTags('x=1', '', true, false)).toEqual([''])
    expect(rowTags('x=1\\tag*{A}', '', false, false)).toEqual(['A'])
  })
  it('keeps align, gather and multline through import and export', () => {
    const src = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\begin{align}\na &= b \\notag \\\\\nc &= d\n\\end{align}\n\\begin{gather*}\nx \\\\ y\n\\end{gather*}\n\\end{document}\n'
    const r = fromLatex(src)
    const eqs = r.doc.content!.filter((n) => n.type === 'mathDisplay')
    expect(eqs.map((e) => e.attrs!.env)).toEqual(['align', 'gather'])
    expect(eqs[0].attrs!.latex).toContain('\\notag')
    const out = toLatex(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }).tex
    expect(out).toContain('\\begin{align}')
    expect(out).toContain('\\notag')
    expect(out).toContain('\\begin{gather*}')
    expect(out).not.toContain('aligned')
  })
})
