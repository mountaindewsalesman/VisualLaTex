import { describe, it, expect } from 'vitest'
import { fromLatex } from '../src/latex-import'
import { toLatexBody, DEFAULT_SETTINGS } from '../src/latex-export'
import { parseLength } from '../src/vspace'
import { classStyleCss, profileFromPreamble } from '../src/classstyle'

const doc = (body: string) => fromLatex(`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`).doc
const types = (d: any) => d.content.map((n: any) => n.type)

describe('vertical space', () => {
  it('imports \\vspace, skips and \\\\[len] as space blocks and exports them back', () => {
    const d = doc('First.\n\n\\vspace{1cm}\n\nSecond.\n\\bigskip\n\nThird.\\vspace*{-2\\baselineskip}\n\n\\vfill\nEnd.\\\\[2em]\n\nLast.')
    const vs = d.content!.filter((n: any) => n.type === 'vspace').map((n: any) => n.attrs)
    expect(vs).toEqual([
      { cmd: 'vspace', amount: '1cm' },
      { cmd: 'bigskip', amount: '1em' },
      { cmd: 'vfill', amount: '1em' },
    ])
    const out = toLatexBody(d, DEFAULT_SETTINGS).tex
    for (const t of ['\\vspace{1cm}', '\\bigskip', '\\vspace*{-2\\baselineskip}', '\\vfill']) expect(out).toContain(t)
    expect(types(doc('A.\n\n\\\\[3mm]\n\nB.'))).toContain('vspace')
    // inside a paragraph \vspace stays in the text, as LaTeX adds it after the line
    expect(JSON.stringify(d)).toContain('"latex":"\\\\vspace*{-2\\\\baselineskip}"')
  })
  it('keeps \\vspace inside text-only places verbatim', () => {
    const d = doc('\\begin{tabular}{c}a\\vspace{2pt} \\\\ b\\end{tabular}')
    expect(JSON.stringify(d)).toContain('\\\\vspace{2pt}')
  })
  it('measures lengths', () => {
    expect(parseLength('1in').px).toBeCloseTo(96)
    expect(parseLength('2em', 10).px).toBe(20)
    expect(parseLength('0.5\\baselineskip', 10).px).toBeCloseTo(6)
    expect(parseLength('-3mm').px).toBeLessThan(0)
    expect(parseLength('1em plus 1fill', 10).px).toBe(10)
    expect(parseLength('\\fill').fill).toBe(true)
    expect(parseLength('12pt').unit).toBe('pt')
  })
})

describe('letter case', () => {
  it('round-trips \\MakeUppercase, \\textsc and \\scshape', () => {
    const d = doc('An \\MakeUppercase{upper} and \\textsc{Small Caps} and {\\scshape group}.')
    const marks = JSON.stringify(d)
    expect(marks).toContain('"case":"upper"')
    expect(marks).toContain('"case":"sc"')
    const out = toLatexBody(d, DEFAULT_SETTINGS).tex
    expect(out).toContain('\\MakeUppercase{upper}')
    expect(out).toContain('\\textsc{Small Caps}')
    expect(out).toContain('\\textsc{group}')
  })
})

describe('document class styles', () => {
  it('styles amsart titles in capitals and sections in small caps', () => {
    const css = classStyleCss('\\documentclass[11pt]{amsart}\n')
    expect(css).toMatch(/\.doc-title \{[^}]*text-transform: uppercase/)
    expect(css).toMatch(/h1:not[^{]*\{[^}]*'LM Caps'/)
  })
  it('uses Roman numerals and capitals for revtex sections', () => {
    const css = classStyleCss('\\documentclass[aps,prl]{revtex4-2}')
    expect(css).toContain('upper-roman')
    expect(css).toMatch(/h1:not[^{]*\{[^}]*uppercase/)
  })
  it('reads titlesec, sectsty and \\thesection', () => {
    const p = profileFromPreamble(String.raw`\documentclass{article}
\usepackage{titlesec,sectsty}
\titleformat{\section}{\normalfont\Large\bfseries\centering}{\thesection}{1em}{\MakeUppercase}
\titleformat*{\subsection}{\large\scshape}
\subsubsectionfont{\itshape}
\renewcommand{\thesection}{\Roman{section}}`)
    expect(p.section).toMatchObject({ upper: true, weight: 700, align: 'center', size: '1.44em' })
    expect(p.subsection).toMatchObject({ sc: true, size: '1.2em' })
    expect(p.subsubsection).toMatchObject({ italic: true })
    expect(p.numbers?.section).toBe('Roman')
  })
  it('leaves plain article alone', () => {
    expect(classStyleCss('\\documentclass{article}')).not.toMatch(/text-transform|small-caps|LM Caps/)
  })
})

describe('LaTeX parity details', () => {
  const SRC = String.raw`\documentclass[12pt]{amsart}
\theoremstyle{definition}
\newtheorem{problem}{}
\newtheorem*{sol}{Solution}
\setlength{\parindent}{0pt}
\begin{document}
\title{Generating Functions}
\author{A. Writer}
\date{Octo2ber, 2026}
\maketitle
\problem Jon orders hot dogs.\footnote{From a book with $x^2$.}

\sol[Linda + Abi]
We can use $h(x)$.
$$h(x)^3$$
and so on.
\end{document}
\problem After the end.
`
  it('reads theorem commands, footnotes, \\maketitle and the text after \\end{document}', () => {
    const r = fromLatex(SRC)
    const json = JSON.stringify(r.doc)
    expect(json).toContain('"latex":"\\\\problem"')
    expect(json).toContain('"latex":"\\\\sol[Linda + Abi]"')
    expect(json).toContain('"type":"footnote","attrs":{"latex":"From a book with $x^2$."}')
    expect(json).toContain('"maketitle":true')
    expect(json).toContain('"role":"date"')
    expect(json).toContain('"cont":true')
    expect(json).not.toContain('After the end')
    expect(r.trailer).toContain('\\problem After the end.')
    const out = toLatexBody(r.doc, DEFAULT_SETTINGS).tex
    expect(out).toContain('\\title{Generating Functions}\n\\author{A. Writer}\n\\date{Octo2ber, 2026}\n\\maketitle')
    expect(out).toContain('\\problem Jon orders hot dogs.\\footnote{From a book with $x^2$.}')
    expect(out).toContain('\\sol[Linda + Abi] We can use')
    expect(out).toMatch(/\\]\nand so on\./)
  })
})

describe('parity with pdflatex on other documents', () => {
  it('takes 10pt when the class gives no size', () => {
    expect(fromLatex('\\documentclass{article}\\begin{document}x\\end{document}').settings.fontSize).toBe(10)
  })
  it('keeps \\and between authors', () => {
    const r = fromLatex('\\documentclass{article}\\title{T}\\author{A \\and B}\\begin{document}\\maketitle\nx\\end{document}')
    expect(toLatexBody(r.doc as any, r.settings as any).tex).toContain('\\author{A \\and B}')
  })
  it("sets amsart's abstract after the title and writes it back before \\maketitle", () => {
    const src = '\\documentclass{amsart}\\title{T}\\begin{document}\\begin{abstract}\nAbs.\n\\end{abstract}\n\\maketitle\nBody.\\end{document}'
    const r = fromLatex(src)
    const types = r.doc.content!.map((b: any) => b.type + (b.attrs?.env ? ':' + b.attrs.env : ''))
    expect(types.indexOf('title')).toBeLessThan(types.indexOf('envBlock:abstract'))
    const tex = toLatexBody(r.doc as any, r.settings as any).tex
    expect(tex.indexOf('\\begin{abstract}')).toBeLessThan(tex.indexOf('\\maketitle'))
  })
})

describe('\\vspace units', () => {
  it('reads px as pdfTeX does (1px = 1bp)', () => {
    expect(parseLength('20px', 16).px).toBeCloseTo((20 * 96) / 72, 3)
  })
})
