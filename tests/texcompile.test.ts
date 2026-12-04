import { describe, it, expect } from 'vitest'
import { buildCompileForm } from '../src/texcompile'

const enc = (s: string) => new TextEncoder().encode(s)
const get = (f: [string, string][], name: string) => f.filter(([n]) => n === name).map(([, v]) => v)

describe('compile with LaTeX (texlive.net form)', () => {
  it('renames the main file, flattens folders and replaces images', () => {
    const files = {
      'paper.tex': enc('\\documentclass{article}\\usepackage{graphicx}\\begin{document}\\input{ch/one}\\includegraphics[width=0.5\\linewidth]{img/cat.png}\\end{document}'),
      'ch/one.tex': enc('Hello'),
      'img/cat.png': new Uint8Array([137, 80, 78, 71, 0, 0, 1]),
      'img/': new Uint8Array(),
    }
    const f = buildCompileForm(files, 'paper.tex')
    expect(get(f.fields, 'filename[]')).toEqual(['document.tex', 'ch-one.tex'])
    const main = get(f.fields, 'filecontents[]')[0]
    expect(main).toContain('\\input{ch-one}')
    expect(main).toContain('\\includegraphics[width=0.5\\linewidth]{example-image}')
    expect(f.placeholders).toEqual(['img/cat.png'])
    expect(get(f.fields, 'engine')).toEqual(['pdflatex'])
    expect(f.tooLarge).toBe(false)
  })
  it('uses lualatex for fontspec documents', () => {
    const f = buildCompileForm({ 'main.tex': enc('\\documentclass{article}\\usepackage{fontspec}') }, 'main.tex')
    expect(get(f.fields, 'engine')).toEqual(['lualatex'])
  })
})
