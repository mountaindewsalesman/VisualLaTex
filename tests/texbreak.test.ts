import { describe, it, expect } from 'vitest'
import { hyphenPoints, badness, breakParagraph, type Item } from '../src/texbreak'
import overfull from './overfull-par.json'

const hy = (w: string) => {
  const pts = hyphenPoints(w)
  let out = ''
  for (let i = 0; i < w.length; i++) out += (pts.includes(i) ? '-' : '') + w[i]
  return out
}

describe('TeX hyphenation (hyphen.tex, \\lefthyphenmin 2, \\righthyphenmin 3)', () => {
  it('matches pdflatex \\showhyphens', () => {
    // from pdflatex's log for the same words
    const tex = 'as-so-ciate hy-phen-ation dis-crim-i-nant in-creas-ing be-hav-ior en-tirety ta-ble project so-lu-tions presents reci-procity ev-ery-thing nev-er-the-less math-e-mat-i-cal equa-tion pos-i-tive func-tion sig-nif-i-cantly poly-no-mial deriva-tive'
    for (const w of tex.split(' ')) expect(hy(w.replace(/-/g, ''))).toBe(w)
  })
})

describe('TeX badness and breaking', () => {
  it('computes badness as TeX does', () => {
    expect(badness(0, 10)).toBe(0)
    expect(badness(10, 10)).toBe(100)
    expect(badness(5, 10)).toBe(12)
    expect(badness(30, 10)).toBe(2698)
    expect(badness(50, 10)).toBe(10000)
  })
  it('prefers even spacing over a greedy fill', () => {
    // words of width 10 with spaces 3 (+1.5 -1): 7 words, line width 40
    const items: Item[] = []
    for (let i = 0; i < 7; i++) {
      if (i) items.push({ k: 'glue', w: 3, y: 3, z: 1 })
      items.push({ k: 'box', w: 10 })
    }
    items.push({ k: 'pen', w: 0, p: 10000 }, { k: 'glue', w: 0, y: 0, z: 0, fil: true }, { k: 'pen', w: 0, p: -10000, f: true, final: true })
    const r = breakParagraph(items, 40)!
    // three words (36 natural, stretch 6) set to 40 with badness 29; four (49) cannot shrink to 40
    expect(r.lines.length).toBe(3)
    expect(r.lines.every((l) => l.badness <= 200)).toBe(true)
  })
  it("sets an overfull line when nothing else is left, as TeX's final pass does (§854)", () => {
    // a paragraph with a formula too wide to fit after any feasible break ("... the inequality becomes
    // $x^2 + 2xy + y^2 \le x^2 + 2|xy| + y^2$"): with several breaks active, the last one left must still
    // be taken with an overfull line, as TeX does, rather than the paragraph getting no breaks at all
    const { width, items } = overfull as { width: number; items: Item[] }
    const r = breakParagraph(items, width)
    expect(r).not.toBeNull()
    expect(r!.lines.map((l) => l.badness)).toEqual([0, 10001, 10, 9, 0])
  })
})

describe('breaking inline math', () => {
  it('breaks after a relation at \\relpenalty and discards the glue after it', () => {
    // words 10 wide with spaces 3 (+1.5 -1), then a formula a = b: pieces "a =" (8) and "b" (5) with 5mu glue
    const items: Item[] = []
    for (let i = 0; i < 3; i++) items.push({ k: 'box', w: 10 }, { k: 'glue', w: 3, y: 1.5, z: 1 })
    items.push({ k: 'box', w: 8, ms: { pos: 1, mu: 0.5 } })
    items.push({ k: 'pen', w: 0, p: 500, mb: { pos: 1, cut: 3 } }, { k: 'glue', w: 2.5, y: 2.5, z: 0, nobreak: true })
    items.push({ k: 'box', w: 5, ms: { pos: 1, mu: 0.5 } }, { k: 'box', w: 0 })
    for (let i = 0; i < 3; i++) items.push({ k: 'glue', w: 3, y: 1.5, z: 1 }, { k: 'box', w: 10 })
    items.push({ k: 'pen', w: 0, p: 10000 }, { k: 'glue', w: 0, y: 0, z: 0, fil: true }, { k: 'pen', w: 0, p: -10000, f: true, final: true })
    // the first line is the three words and "a =" (47 natural), exactly the width
    const r = breakParagraph(items, 47)!
    const first = items[r.lines[0].end]
    expect(first.k === 'pen' && first.mb?.cut).toBe(3)
    // the second line starts with "b": the glue after the relation went with the break
    expect(items[r.lines[1].start]).toMatchObject({ k: 'box', w: 5 })
  })
})
