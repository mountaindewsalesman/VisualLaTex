import { describe, it, expect } from 'vitest'
import { FloatPlacer, floatParams, type Flt } from '../src/floats'
import { floatSpec } from '../src/figure'

const PT = 96 / 72.27
const colht = 550 * PT
const mk = (id: number, spec: string, hPt: number, type = 'figure'): Flt => ({ id, type, spec: floatSpec(spec)!, h: hPt * PT })

describe('float placement (latex.ltx output routine)', () => {
  it('reads placement specifiers as \\@xfloat does', () => {
    expect(floatSpec('')).toEqual({ h: false, t: true, b: true, p: true, bang: false })
    expect(floatSpec('!')).toEqual({ h: false, t: true, b: true, p: true, bang: true })
    expect(floatSpec('H')).toBeNull()
    expect(floatSpec(null)).toBeNull()
    expect(floatSpec('ht')).toEqual({ h: true, t: true, b: false, p: false, bang: false })
  })

  it('puts a float at the top of the current page when it fits \\topfraction', () => {
    const p = new FloatPlacer(floatParams('std', 10, colht))
    expect(p.addToCurCol(mk(0, '', 100), 0, 50 * PT)).toBe('top')
    expect(p.topArea(0)).toBeCloseTo((100 + 20) * PT)
  })

  it('defers a float too tall for the top and the bottom, then makes a page of floats', () => {
    const p = new FloatPlacer(floatParams('std', 10, colht))
    expect(p.addToCurCol(mk(0, '', 400), 0, 50 * PT)).toBe('defer')
    // more than \floatpagefraction of the page: a page of floats comes before the next text page
    expect(p.nextTextPage(0)).toBe(2)
    expect(p.pages[1].fpage?.map((f) => f.id)).toEqual([0])
  })

  it('keeps floats of a type in order: a later one waits while an earlier one is deferred', () => {
    const p = new FloatPlacer(floatParams('std', 10, colht))
    expect(p.addToCurCol(mk(0, 'p', 100), 0, 50 * PT)).toBe('defer')
    expect(p.addToCurCol(mk(1, 't', 50), 0, 60 * PT)).toBe('defer')
    // a table is another type and may pass them
    expect(p.addToCurCol(mk(2, 't', 50, 'table'), 0, 70 * PT)).toBe('top')
  })

  it('sets h floats here, and turns a deferred h into ht', () => {
    const p = new FloatPlacer(floatParams('std', 10, colht))
    expect(p.addToCurCol(mk(0, 'h', 100), 0, 100 * PT)).toBe('here')
    expect(p.addToCurCol(mk(1, 'h', 100), 0, 500 * PT)).toBe('defer')
    expect(p.nextTextPage(0)).toBe(1)
    expect(p.pages[1].top.map((f) => f.id)).toEqual([1])
  })

  it('flushes everything at \\clearpage onto pages of floats', () => {
    const p = new FloatPlacer(floatParams('std', 10, colht))
    p.addToCurCol(mk(0, 'p', 100), 0, 500 * PT)
    p.addToCurCol(mk(1, 'p', 100), 0, 500 * PT)
    expect(p.clearPage(0)).toBe(2)
    expect(p.pages[1].fpage?.map((f) => f.id)).toEqual([0, 1])
  })
})
