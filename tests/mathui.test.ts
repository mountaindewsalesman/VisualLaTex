import { describe, it, expect } from 'vitest'
import { mathColorsToXcolor } from '../src/aliases'
import { cleanMath } from '../src/latex-export'
import { ROOT_TEMPLATES } from '../src/aliases'

describe('math colours in the export', () => {
  it('writes MathLive hex colours the way xcolor reads them', () => {
    expect(mathColorsToXcolor('a+\\textcolor{#c0392b}{b}')).toBe('a+\\textcolor[HTML]{C0392B}{b}')
    expect(mathColorsToXcolor('{\\color{#0af} x}')).toBe('{\\color[HTML]{00AAFF} x}')
    expect(mathColorsToXcolor('\\mathcolor{#112233}{x}')).toBe('\\textcolor[HTML]{112233}{x}')
  })
  it('leaves named colours and models alone', () => {
    const s = '\\textcolor{red}{a}\\textcolor[HTML]{C0392B}{b}\\color{blue!50}c'
    expect(mathColorsToXcolor(s)).toBe(s)
  })
  it('is applied by cleanMath', () => {
    expect(cleanMath('\\frac{\\textcolor{#ff0000}{1}}{2}')).toBe("\\frac{\\textcolor{red}{1}}{2}") // xcolor's base colours by name (texcolor.ts)
  })
})

describe('root templates', () => {
  it('produce plain \\sqrt[n]{x}', () => {
    expect(ROOT_TEMPLATES.map((r) => r.latex)).toEqual(['\\sqrt{#@}', '\\sqrt[3]{#@}', '\\sqrt[#?]{#@}'])
  })
})
