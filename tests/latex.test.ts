import { describe, it, expect } from 'vitest'
import { toLatex, escapeText, cleanMath, DEFAULT_SETTINGS } from '../src/latex-export'
import { fromLatex } from '../src/latex-import'
import { WELCOME_TEX } from '../src/welcome'

const doc = (...content: any[]) => ({ type: 'doc', content })
const p = (...content: any[]) => ({ type: 'paragraph', content })
const t = (text: string, marks?: any[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) })
const body = (tex: string) => tex.split('\\begin{document}')[1].split('\\end{document}')[0].trim()

describe('export', () => {
  it('escapes special characters', () => {
    expect(escapeText('50% of $5 & #1_a {b} ~ ^ \\')).toBe(
      '50\\% of \\$5 \\& \\#1\\_a \\{b\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}',
    )
  })

  it('cleans MathLive output and aliases', () => {
    expect(cleanMath('\\infinity+\\frac{\\placeholder{}}{2}+\\differentialD x')).toBe('\\infty+\\frac{}{2}+\\mathrm{d} x')
  })

  it('serializes blocks, marks and math', () => {
    const { tex } = toLatex(
      doc(
        { type: 'title', content: [t('My Notes')] },
        { type: 'heading', attrs: { level: 1 }, content: [t('Intro')] },
        p(t('Hello '), t('bold', [{ type: 'bold' }]), t(' and '), { type: 'mathInline', attrs: { latex: 'x^2' } }),
        { type: 'mathDisplay', attrs: { latex: 'a=b', numbered: true } },
        { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }] },
        { type: 'pageBreak' },
        p(t('big', [{ type: 'textStyle', attrs: { fontSize: '1.44em', color: '#ff0000' } }])),
      ),
      DEFAULT_SETTINGS,
    )
    const b = body(tex)
    expect(b).toContain('\\begin{center}\n  {\\LARGE\\bfseries My Notes\\par}\n\\end{center}')
    expect(b).toContain('\\section{Intro}')
    expect(b).toContain('Hello \\textbf{bold} and $x^2$')
    expect(b).toContain('\\begin{equation}\n  a=b\n\\end{equation}')
    expect(b).toContain('\\begin{itemize}\n  \\item one\n\\end{itemize}')
    expect(b).toContain('\\newpage')
    // a size over the whole paragraph ends it inside its group; xcolor's red by name
    expect(b).toContain('{\\Large \\textcolor{red}{big}\\par}')
  })

  it('uses starred sections when numbering is off', () => {
    const { tex } = toLatex(doc({ type: 'heading', attrs: { level: 2 }, content: [t('X')] }), { ...DEFAULT_SETTINGS, numberSections: false })
    expect(tex).toContain('\\subsection*{X}')
    expect(tex).toContain('\\setcounter{secnumdepth}{0}')
  })

  it('collects images with unique names', () => {
    const src = 'data:image/png;base64,AAAA'
    const { tex, images } = toLatex(
      doc(
        { type: 'figure', attrs: { src, name: 'a plot.png', width: 0.5, align: 'center', caption: 'Cap' } },
        { type: 'figure', attrs: { src: 'data:image/jpeg;base64,BBBB', name: 'a plot.png', width: 1, align: 'left', caption: '' } },
      ),
      DEFAULT_SETTINGS,
    )
    expect(images.map((i) => i.name)).toEqual(['images/a-plot.png', 'images/a-plot.jpg'])
    expect(tex).toContain('\\includegraphics[width=0.50\\linewidth]{images/a-plot.png}')
    expect(tex).toContain('\\caption{Cap}')
  })
})

describe('import', () => {
  it('parses common LaTeX', () => {
    const r = fromLatex(String.raw`\documentclass[12pt,a4paper]{article}
\title{Big \emph{Title}}
\begin{document}
\maketitle
\section*{Start}
Some \textbf{bold} text with $a+b$ and \(c\). % comment
Line two of paragraph.

\begin{align*}
x &= 1 \\
y &= 2
\end{align*}
\begin{enumerate}
\item First \item Second
  \begin{itemize}\item nested\end{itemize}
\end{enumerate}
\end{document}`)
    expect(r.settings).toMatchObject({ fontSize: 12, paper: 'a4' })
    const types = r.doc.content!.map((n) => n.type)
    expect(types[0]).toBe('title')
    expect(types).toContain('heading')
    const para = r.doc.content!.find((n) => n.type === 'paragraph' && n.content?.some((c) => c.type === 'mathInline'))!
    expect(para.content!.map((c) => c.text ?? c.attrs?.latex)).toEqual([
      'Some ', 'bold', ' text with ', 'a+b', ' and ', 'c', '. Line two of paragraph.',
    ])
    const eq = r.doc.content!.find((n) => n.type === 'mathDisplay')!
    expect(eq.attrs!.latex).toContain('\\begin{aligned}')
    expect(eq.attrs!.numbered).toBe(false)
    const list = r.doc.content!.find((n) => n.type === 'orderedList')!
    expect(list.content!.length).toBe(2)
    expect(list.content![1].content!.some((n) => n.type === 'bulletList')).toBe(true)
  })

  it('round-trips the welcome document', () => {
    const first = fromLatex(WELCOME_TEX)
    const tex1 = toLatex(first.doc, { ...DEFAULT_SETTINGS, ...first.settings }, 'Welcome').tex
    const second = fromLatex(tex1)
    const tex2 = toLatex(second.doc, { ...DEFAULT_SETTINGS, ...second.settings }, 'Welcome').tex
    expect(tex2).toBe(tex1)
    expect(second.doc.content![0].type).toBe('title')
  })

  it("shows TeX's input quotes as typeset and exports the original characters", () => {
    const src = "It's a `quote' and ``double'' -- en --- em \\texttt{it's}.\n"
    const r = fromLatex(`\\begin{document}\n${src}\\end{document}`)
    const text = JSON.stringify(r.doc)
    expect(text).toContain('It’s a ‘quote’ and “double” – en — em')
    expect(text).toContain("it's")
    const tex = toLatex(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, 'T').tex
    expect(tex).toContain("It's a `quote' and ``double'' -- en --- em")
  })

  it('round-trips figures through a zip image map', () => {
    const src = 'data:image/png;base64,AAAA'
    const { tex, images } = toLatex(
      doc({ type: 'figure', attrs: { src, name: 'x.png', width: 0.4, align: 'right', caption: 'A 50% cut' } }, p(t('after'))),
      DEFAULT_SETTINGS,
    )
    const map: Record<string, string> = Object.fromEntries(images.map((i) => [i.name, i.name]))
    const back = fromLatex(tex, { resolveImage: (n) => map[n] ?? null })
    const fig = back.doc.content!.find((n) => n.type === 'figure')!
    expect(fig.attrs).toMatchObject({ file: 'images/x.png', width: 0.4, caption: 'A 50% cut' })
    const back2 = fromLatex(toLatex(doc({ type: 'figure', attrs: { file: 'images/x.png', name: 'x.png', width: 0.4, align: 'right', caption: '' } }), DEFAULT_SETTINGS).tex)
    expect(back2.doc.content![0].attrs).toMatchObject({ align: 'right', file: 'images/x.png' })
  })

  it('round-trips tables', () => {
    const table = {
      type: 'table',
      content: [
        { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('A'))] }, { type: 'tableHeader', content: [p(t('B'))] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('1 & 2'))] }, { type: 'tableCell', content: [p({ type: 'mathInline', attrs: { latex: 'x' } })] }] },
      ],
    }
    const { tex } = toLatex(doc(table), DEFAULT_SETTINGS)
    const back = fromLatex(tex).doc.content![0]
    expect(back.type).toBe('table')
    expect(back.content![0].content![0].type).toBe('tableHeader')
    expect(back.content![1].content![0].content![0].content![0].text).toBe('1 & 2')
  })

  it('keeps the column spec, rules and float of a tabular', () => {
    const src = '\\begin{document}\n\\begin{table}[h]\n\\centering\n\\begin{tabular}{|l|c|p{3cm}|}\n\\hline\nA & B & C \\\\\n\\hline\n1 & \\multicolumn{2}{c}{2} \\\\\n\\cline{1-1}\n3 & 4 & 5 \\\\\n\\hline\n\\end{tabular}\n\\caption{Cap}\n\\end{table}\n\\end{document}'
    const t0 = fromLatex(src).doc.content![0]
    expect(t0.attrs).toMatchObject({ float: true, caption: 'Cap', place: 'center', end: 'h' })
    expect(t0.content![0].content![1].attrs).toMatchObject({ align: 'center', bl: true })
    expect(t0.content![0].content![2].attrs).toMatchObject({ pw: '3cm', br: true })
    expect(t0.content![2].attrs).toMatchObject({ rules: 'c' })
    const tex = toLatex(doc(t0), DEFAULT_SETTINGS).tex
    expect(tex).toContain('\\begin{tabular}{|l|c|p{3cm}|}')
    expect(tex).toContain('\\multicolumn{2}{c}{2}')
    expect(tex).toContain('\\cline{1-1}')
    expect(tex).toContain('\\caption{Cap}')
    expect(tex).toContain('\\centering')
  })

  it('round-trips doubled rules, a caption above the tabular and nested-brace multicolumn specs', () => {
    const src = '\\renewcommand{\\arraystretch}{1.5}\n\\begin{document}\n\\begin{table}[h]\n\\centering\n\\caption{On top}\n\\begin{tabular}{|l|c|}\n\\hline\\hline\nA & B \\\\\n\\hline\n\\multicolumn{1}{|p{1cm}|}{x} & y \\\\\n\\hline\\hline\n\\end{tabular}\n\\end{table}\n\\end{document}'
    const t0 = fromLatex(src).doc.content![0]
    expect(t0.attrs).toMatchObject({ caption: 'On top', cappos: 'above', end: 'h h', stretch: 1.5 })
    expect(t0.content![0].attrs).toMatchObject({ rules: 'h h' })
    expect(t0.content![1].content![0].attrs).toMatchObject({ pw: '1cm' })
    const tex = toLatex(doc(t0), DEFAULT_SETTINGS).tex
    expect(tex).toMatch(/\\caption\{On top\}\n\\begin\{tabular\}/)
    expect(tex).toContain('\\hline\n\\hline\nA & B')
    expect(tex).toMatch(/\\hline\n\\hline\n\\end\{tabular\}/)
    expect(tex).toContain('\\multicolumn{1}{|p{1cm}}{x}')
  })
})
