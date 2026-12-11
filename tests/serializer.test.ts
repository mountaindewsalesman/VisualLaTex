import { describe, it, expect } from 'vitest'
import { toLatex, toLatexBody, toLatexDocument, cleanMath, captionLatex, captionText, DEFAULT_SETTINGS, mergePreamble } from '../src/latex-export'
import { inlineLatex } from '../src/latex-inline'
import { colorFromLatex, colorToLatex, mathColorsToEditor, mathColorsToLatex } from '../src/texcolor'
import { fromLatex } from '../src/latex-import'

const T = (text: string, ...marks: any[]) => ({ type: 'text', text, ...(marks.length ? { marks } : {}) })
const P = (...content: any[]) => ({ type: 'paragraph', content })
const doc = (...content: any[]) => ({ type: 'doc', content })
const bold = { type: 'bold' }
const italic = { type: 'italic' }
const style = (fontSize: string | null, color: string | null) => ({ type: 'textStyle', attrs: { fontSize, color } })
const body = (d: any) => toLatexBody(d, DEFAULT_SETTINGS).tex
const inl = (nodes: any[], scope: 'inline' | 'group' | 'paragraph' = 'inline') =>
  inlineLatex(nodes, { text: (s) => s, atom: (n) => (n.type === 'mathInline' ? `$${n.attrs.latex}$` : ''), scope })

/** export, import the result, export again: the second export must be the first */
function idempotent(d: any, preamble?: string) {
  const one = toLatexDocument(d, DEFAULT_SETTINGS, { title: 'T', preamble }).tex
  const r = fromLatex(one)
  const two = toLatexDocument(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, { title: r.title, preamble: r.preamble, trailer: r.trailer }).tex
  expect(two).toBe(one)
  return one
}

describe('inline serializer: marks are ranges', () => {
  it('keeps a mark open across the nodes that share it', () => {
    expect(inl([T('a', bold), T('b', bold, italic), T('c', bold)])).toBe('\\textbf{a\\textit{b}c}')
  })

  it('opens the longest-running mark outermost', () => {
    // italic runs over the whole, bold only over the middle
    expect(inl([T('a', italic), T('b', bold, italic), T('c', italic)])).toBe('\\textit{a\\textbf{b}c}')
    expect(inl([T('a', bold, italic), T('b', italic)])).toBe('\\textit{\\textbf{a}b}')
  })

  it('closes and reopens only what overlapping ranges force', () => {
    expect(inl([T('a', bold), T('b', bold, italic), T('c', italic)])).toBe('\\textbf{a\\textit{b}}\\textit{c}')
  })

  it('splits textStyle into a size and a colour that nest independently', () => {
    const red = style('1.44em', '#FF0000')
    const blue = style('1.44em', '#0000FF')
    expect(inl([T('a', red), T('b', blue)])).toBe('{\\Large \\textcolor{red}{a}\\textcolor{blue}{b}}')
  })

  it('writes a size over a whole group as a bare declaration, over a whole paragraph with its \\par', () => {
    expect(inl([T('x', style('2.074em', null))], 'group')).toBe('\\huge x')
    expect(inl([T('x', style('2.074em', null))], 'paragraph')).toBe('{\\huge x\\par}')
    expect(inl([T('x'), T('y', style('2.074em', null))], 'paragraph')).toBe('x{\\huge y}')
  })

  it('lets marks run over formulas and other inline nodes', () => {
    const c = style(null, '#C0392B')
    expect(inl([T('a ', c), { type: 'mathInline', attrs: { latex: 'x' }, marks: [c] }, T(' b', c)])).toBe('\\textcolor[HTML]{C0392B}{a $x$ b}')
  })

  it('keeps a leading space after a declaration', () => {
    expect(inl([T('a'), T(' b', style('1.2em', null))])).toBe('a{\\large{} b}')
  })
})

describe('blocks', () => {
  it('does not nest size groups in tables (bare declarations in cells, header bold inside)', () => {
    const s = style('2.488em', '#1A73E8')
    const cell = (type: string, text: string) => ({ type, attrs: { colspan: 1, rowspan: 1, bl: true, br: true }, content: [P(T(text, s))] })
    const b = body(doc({ type: 'table', attrs: { place: 'center' }, content: [
      { type: 'tableRow', attrs: { rules: 'h' }, content: [cell('tableHeader', 'h')] },
      { type: 'tableRow', attrs: { rules: 'h' }, content: [cell('tableCell', 'c')] },
    ] }))
    expect(b).toContain('\\Huge \\textcolor[HTML]{1A73E8}{\\textbf{h}} \\\\')
    expect(b).toContain('\\Huge \\textcolor[HTML]{1A73E8}{c} \\\\')
    expect(b).not.toMatch(/\{\{|\\textbf\{\{/)
  })

  it('writes a display in the paragraph it follows and lists begun in a paragraph without a blank line', () => {
    const b = body(doc(P(T('Before')), { type: 'mathDisplay', attrs: { latex: 'x' } }, { type: 'paragraph', attrs: { cont: true }, content: [T('after')] }))
    expect(b).toBe('Before\n\\[\n  x\n\\]\nafter')
    const l = body(doc(P(T('Lead')), { type: 'bulletList', attrs: { hm: true }, content: [{ type: 'listItem', content: [P(T('i'))] }] }))
    expect(l).toBe('Lead\n\\begin{itemize}\n  \\item i\n\\end{itemize}')
  })
})

describe('colours', () => {
  it('maps xcolor names, models and hex both ways', () => {
    expect(colorFromLatex(null, 'green')).toBe('#00FF00')
    expect(colorToLatex('#00ff00')).toBe('{green}')
    expect(colorFromLatex('rgb', '1,0.5,0')).toBe('#FF8000')
    expect(colorFromLatex('HTML', 'c0392b')).toBe('#C0392B')
    expect(colorToLatex('#c0392b')).toBe('[HTML]{C0392B}')
    expect(colorToLatex('rgb(192, 57, 43)')).toBe('[HTML]{C0392B}')
    // a colour only LaTeX knows stays as written
    expect(colorFromLatex(null, 'myblue')).toBe('myblue')
    expect(colorToLatex('red!50!black')).toBe('{red!50!black}')
  })

  it('turns MathLive colours into xcolor and back', () => {
    expect(mathColorsToLatex('\\textcolor{#1a73e8}{x+}y')).toBe('\\textcolor[HTML]{1A73E8}{x+}y')
    expect(mathColorsToLatex('\\colorbox{#ffff00}{$p$}')).toBe('\\colorbox{yellow}{$p$}')
    expect(mathColorsToLatex('\\fcolorbox{#ff0000}{#123456}{x}')).toBe('\\fcolorbox[HTML]{FF0000}{123456}{x}')
    expect(mathColorsToEditor('\\textcolor[HTML]{1A73E8}{x+}y')).toBe('\\textcolor{#1A73E8}{x+}y')
    expect(mathColorsToEditor('\\color[rgb]{0,0,1}x')).toBe('\\color{#0000FF}x')
  })

  it('cleans MathLive-only commands out of formulas', () => {
    expect(cleanMath('\\frac{\\placeholder{}}{2}+\\sqrt[\\placeholder{}]{x}')).toBe('\\frac{}{2}+\\sqrt{x}')
    expect(cleanMath('\\int f\\,\\differentialD x+\\exponentialE^{\\imaginaryI\\pi}')).toBe('\\int f\\,\\mathrm{d} x+\\mathrm{e}^{\\mathrm{i}\\pi}')
    expect(cleanMath('\\bgcolor{#ff0000}{x}')).toBe('\\colorbox{red}{$x$}')
  })

  it('imports colour declarations and models', () => {
    const r = fromLatex('\\documentclass{article}\\usepackage{xcolor}\\begin{document}\n{\\color{blue} a \\textcolor[rgb]{1,0,0}{b}}\n\\end{document}')
    const marks = (r.doc.content![0].content ?? []).map((n) => n.marks?.find((m) => m.type === 'textStyle')?.attrs?.color)
    expect(marks).toEqual(['#0000FF', '#FF0000'])
  })
})

describe('preamble', () => {
  const SRC = '\\documentclass{article}\n\\usepackage{amsmath}\n\\title{A Title}\n\\author{Ann \\and Bo}\n\\begin{document}\n\\maketitle\nText $x$.\n\\end{document}\n'

  it('keeps an imported preamble as written and adds nothing the body does not use', () => {
    const r = fromLatex(SRC)
    const tex = toLatexDocument(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, { preamble: r.preamble }).tex
    expect(tex.split('\\begin{document}')[0].trim()).toBe(SRC.split('\\begin{document}')[0].trim())
    // \title and \author stay in the preamble only
    expect(tex.split('\\begin{document}')[1]).not.toContain('\\title')
    expect(tex).toContain('\\begin{document}\n\n\\maketitle')
  })

  it('changes the class options only when the settings were changed, in place', () => {
    expect(mergePreamble('\\documentclass[twocolumn]{article}', { ...DEFAULT_SETTINGS, fontSize: 10 })).toBe('\\documentclass[twocolumn]{article}')
    expect(mergePreamble('\\documentclass[twocolumn,10pt]{article}', { ...DEFAULT_SETTINGS, fontSize: 12 })).toBe('\\documentclass[twocolumn,12pt]{article}')
    expect(mergePreamble('\\documentclass[b5paper]{article}', { ...DEFAULT_SETTINGS, fontSize: 10 })).toBe('\\documentclass[b5paper]{article}')
  })

  it('edits the title where the preamble sets it', () => {
    const r = fromLatex(SRC)
    r.doc.content![0].content = [{ type: 'text', text: 'New Title' }]
    const tex = toLatexDocument(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, { preamble: r.preamble }).tex
    expect(tex).toContain('\\title{New Title}\n\\author{Ann \\and Bo}')
  })

  it('adds the packages the body uses, unless the class or a package brings them', () => {
    const d = doc(P(T('c', style(null, '#C0392B')), T('u', { type: 'underline' }), { type: 'mathInline', attrs: { latex: '\\mathbb{R}\\text{ a}' } }))
    const tex = toLatexDocument(d, DEFAULT_SETTINGS, { preamble: '\\documentclass{amsart}\n\\usepackage{tikz}\n' }).tex
    const pre = tex.split('\\begin{document}')[0]
    expect(pre).toContain('\\usepackage[normalem]{ulem}')
    expect(pre).not.toMatch(/usepackage\{(xcolor|amsmath|amssymb|hyperref|graphicx|float)\}/)
    const fresh = toLatex(doc(P(T('plain'))), DEFAULT_SETTINGS).tex
    expect(fresh).not.toMatch(/usepackage(\[[^\]]*\])?\{(xcolor|ulem|amssymb|hyperref|graphicx|float)\}/)
  })
})

describe('captions', () => {
  it('keep their formulas and commands; typed specials are escaped', () => {
    expect(captionText('Results for $\\alpha_1$ \\emph{50\\%} \\& more')).toBe('Results for $\\alpha_1$ \\emph{50%} & more')
    expect(captionLatex('Results for $\\alpha_1$ \\emph{50%} & more')).toBe('Results for $\\alpha_1$ \\emph{50\\%} \\& more')
    expect(captionLatex('a_b #1 2^3')).toBe('a\\_b \\#1 2\\textasciicircum{}3')
  })
})

describe('round trips are stable', () => {
  it('formatting from the editor: overlapping marks, sizes, colours, tables, formulas', () => {
    const s = style('1.44em', '#C0392B')
    const g = style('1.44em', '#27AE60')
    const out = idempotent(doc(
      P(T('Before ', s), T('the ', s, bold), T('ta', s, bold, italic), T('ble', g, bold, italic), T(', some', g, italic), T(' text', g), T('.', s)),
      P(T('Formula '), { type: 'mathInline', attrs: { latex: '\\textcolor{#1a73e8}{x+}y=\\frac{\\placeholder{}}{2}' } }, T(' and '), T('raw ', bold), { type: 'rawInline', attrs: { latex: '\\cite{k}' }, marks: [bold] }, T(' end', bold)),
      { type: 'mathDisplay', attrs: { latex: '\\sqrt[3]{x}\\begin{pmatrix}1 & 2\\\\ 3 & 4\\end{pmatrix}', numbered: true } },
      { type: 'table', attrs: { place: 'center' }, content: [
        { type: 'tableRow', attrs: { rules: 'h' }, content: [
          { type: 'tableHeader', attrs: { colspan: 2, rowspan: 1, align: 'center', bl: true }, content: [P(T('Head', style('2.074em', null)))] },
          { type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, bl: true, br: true, pw: '3cm' }, content: [P(T('Wide'))] },
        ] },
        { type: 'tableRow', attrs: { rules: 'h' }, content: [
          { type: 'tableCell', attrs: { colspan: 1, rowspan: 1, bl: true }, content: [P(T('a', style(null, '#FF0000')))] },
          { type: 'tableCell', attrs: { colspan: 1, rowspan: 1, bl: true }, content: [P(T('b'))] },
          { type: 'tableCell', attrs: { colspan: 1, rowspan: 1, bl: true, br: true, pw: '3cm' }, content: [P(T('c'))] },
        ] },
      ] },
    ))
    expect(out).toContain('\\textcolor[HTML]{1A73E8}{x+}y=\\frac{}{2}')
    expect(out).toContain('\\textbf{raw \\cite{k} end}')
    expect(out).toContain('{\\Large \\textcolor[HTML]{C0392B}{Before \\textbf{the \\textit{ta}}}')
  })

  it('a hand-written document keeps its preamble and commands', () => {
    const src = '\\documentclass[11pt]{article}\n\\usepackage{xcolor}\n\\definecolor{myblue}{HTML}{1A73E8}\n\\begin{document}\nSome \\textcolor{myblue}{blue \\uline{and} $x$} text and \\textcolor{red}{red}.\n\\end{document}\n'
    const r = fromLatex(src)
    const out = toLatexDocument(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, { preamble: r.preamble }).tex
    expect(out).toContain('Some \\textcolor{myblue}{blue \\uline{and} $x$} text and \\textcolor{red}{red}.')
    idempotent(r.doc, r.preamble)
  })
})
