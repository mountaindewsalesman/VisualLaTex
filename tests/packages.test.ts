import { describe, it, expect } from 'vitest'
import { strToU8, strFromU8 } from 'fflate'
import { fromLatex } from '../src/latex-import'
import { toLatex, toLatexBody, DEFAULT_SETTINGS, neededSetup, relPath } from '../src/latex-export'
import { filesToProject, projectToFiles } from '../src/project'

const SRC = String.raw`\documentclass{report}
\usepackage{amsthm,siunitx,tikz,natbib}
\newtheorem{thm}{Theorem}
\newcommand{\kw}[1]{\textbf{#1}}
\begin{document}
\tableofcontents
\chapter{Intro}\label{ch:intro}
See \cref{eq:e} and \citep[p.~3]{knuth84}. Speed is \SI{3}{\meter\per\second}, a \kw{keyword}.
\section*{Unnumbered}
\begin{thm}[Euler]\label{thm:e}
For all $x$, it holds.
\end{thm}
\begin{proof}
Trivial.
\end{proof}
\begin{equation}\label{eq:e}
e^{i\pi}+1=0
\end{equation}
\begin{tikzpicture}
\draw (0,0) -- (1,1);
\end{tikzpicture}
\begin{figure}[h]
\centering
\begin{tikzpicture}\node {A};\end{tikzpicture}
\caption{Drawn}
\end{figure}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}`

describe('generic package support', () => {
  const r = fromLatex(SRC)
  const types = (r.doc.content ?? []).map((n) => n.type)
  const body = toLatexBody(r.doc, DEFAULT_SETTINGS).tex

  it('keeps unknown environments as editable blocks and drawings verbatim', () => {
    expect(types).toContain('envBlock')
    expect(types.filter((t) => t === 'rawBlock').length).toBeGreaterThanOrEqual(3)
    const thm = r.doc.content!.find((n) => n.type === 'envBlock' && n.attrs!.env === 'thm')!
    expect(thm.attrs!.args).toBe('[Euler]')
    expect(body).toContain('\\begin{thm}[Euler]')
    expect(body).toContain('\\begin{proof}')
    expect(body).toContain('\\draw (0,0) -- (1,1);')
    expect(body).toContain('\\node {A};')
    expect(body).toContain('\\tableofcontents')
    expect(body).toContain('\\bibliographystyle{plain}\n\\bibliography{refs}')
  })

  it('keeps references, citations, units, macros and labels', () => {
    expect(body).toContain('\\cref{eq:e}')
    expect(body).toContain('\\citep[p.~3]{knuth84}')
    expect(body).toContain('\\SI{3}{\\meter\\per\\second}')
    expect(body).toContain('\\kw{keyword}')
    expect(body).toContain('\\chapter{Intro}\\label{ch:intro}')
    expect(body).toContain('\\section*{Unnumbered}')
    expect(body).toMatch(/\\begin\{equation\}\\label\{eq:e\}/)
  })

  it('round-trips stably', () => {
    const tex1 = toLatex(r.doc, { ...DEFAULT_SETTINGS, ...r.settings }, 'x', r.preamble).tex
    const again = fromLatex(tex1)
    const tex2 = toLatex(again.doc, { ...DEFAULT_SETTINGS, ...again.settings }, 'x', again.preamble).tex
    expect(tex2).toBe(tex1)
  })

  it('adds packages and theorem declarations a new document needs', () => {
    const setup = neededSetup('\\begin{theorem}x\\end{theorem} $\\dv{f}{x}$ \\SI{1}{\\metre} \\begin{tikzpicture}\\end{tikzpicture}')
    expect(setup).toEqual(expect.arrayContaining(['\\usepackage{amsthm}', '\\usepackage{physics}', '\\usepackage{siunitx}', '\\usepackage{tikz}', '\\newtheorem{theorem}{Theorem}']))
    expect(neededSetup('\\SI{1}{m}', '\\usepackage{siunitx}')).toEqual([])
  })

  it('writes paths relative to the main file', () => {
    expect(relPath('src/fig/a.png', 'src')).toBe('fig/a.png')
    expect(relPath('img/a.png', 'src')).toBe('../img/a.png')
    expect(relPath('a.png', '')).toBe('a.png')
  })

  it('handles subfiles, !TEX root and nested main files', () => {
    const entries = {
      'paper/src/main.tex': strToU8('\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\subfile{parts/a}\n\\input chapters/b\n\\includegraphics{../img/p.png}\n\\end{document}'),
      'paper/src/parts/a.tex': strToU8('\\documentclass[../main.tex]{subfiles}\n\\begin{document}\nPart A.\n\\end{document}'),
      'paper/src/chapters/b.tex': strToU8('% !TEX root = ../main.tex\nChapter B.'),
      'paper/img/p.png': new Uint8Array([137, 80, 78, 71]),
    }
    const { project, data } = filesToProject(entries, 'p', 'paper')
    expect(project.main).toBe('src/main.tex')
    const main = JSON.stringify(project.files['src/main.tex'])
    expect(main).toContain('"file":"src/parts/a.tex"')
    expect(main).toContain('"cmd":"subfile"')
    expect(main).toContain('"file":"src/chapters/b.tex"')
    expect(main).toContain('"file":"img/p.png"')
    const out = projectToFiles(project, data)
    const tex = strFromU8(out['src/main.tex'])
    expect(tex).toContain('\\subfile{parts/a.tex}')
    expect(tex).toContain('\\input{chapters/b}')
    expect(tex).toContain('{../img/p.png}')
    expect(strFromU8(out['src/parts/a.tex'])).toContain('\\documentclass[../main.tex]{subfiles}')
  })
})
