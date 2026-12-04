import { describe, it, expect } from 'vitest'
import { strToU8, strFromU8, zipSync, unzipSync } from 'fflate'
import { filesToProject, projectToFiles, movePath, uniquePath, projectText } from '../src/project'
import { WELCOME_FILES } from '../src/welcome'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])

function overleafZip() {
  return unzipSync(
    zipSync({
      'thesis/main.tex': strToU8(String.raw`\documentclass{report}
\usepackage{graphicx}
\graphicspath{{figures/}}
\newcommand{\R}{\mathbb{R}}
\title{My Thesis}
\begin{document}
\maketitle
\input{chapters/intro}
\include{chapters/results}
\bibliography{refs}
\end{document}`),
      'thesis/chapters/intro.tex': strToU8(String.raw`\chapter{Introduction}
Let $f:\R\to\R$.
\includegraphics[width=0.5\linewidth]{plot}`),
      'thesis/chapters/results.tex': strToU8(String.raw`\section{Results}
Done.`),
      'thesis/figures/plot.png': PNG,
      'thesis/refs.bib': strToU8('@book{a, title={A}}'),
      'thesis/main.pdf': PNG,
      'thesis/main.aux': strToU8('junk'),
      '__MACOSX/thesis/._main.tex': strToU8('junk'),
    }),
  )
}

describe('projects', () => {
  it('imports an Overleaf-style zip', () => {
    const { project, data } = filesToProject(overleafZip(), 'p1', 'thesis')
    expect(project.main).toBe('main.tex')
    expect(Object.keys(project.files).sort()).toEqual(['chapters/intro.tex', 'chapters/results.tex', 'main.tex', 'refs.bib'])
    expect(Object.keys(project.assets)).toEqual(['figures/plot.png'])
    expect(data['figures/plot.png']).toMatch(/^data:image\/png;base64,/)
    expect(project.preamble).toContain('\\newcommand{\\R}')
    const main = JSON.stringify(project.files['main.tex'])
    expect(main).toContain('"file":"chapters/intro.tex"')
    expect(main).toContain('"file":"chapters/results.tex"')
    expect(JSON.stringify(project.files['chapters/intro.tex'])).toContain('"file":"figures/plot.png"')
    expect(projectText(project)).toContain('Introduction')
  })

  it('exports the project as a LaTeX folder and re-imports it', () => {
    const { project, data } = filesToProject(overleafZip(), 'p1', 'thesis')
    const out = projectToFiles(project, data)
    expect(Object.keys(out).sort()).toEqual(['chapters/intro.tex', 'chapters/results.tex', 'figures/plot.png', 'main.tex', 'refs.bib'])
    const main = strFromU8(out['main.tex'])
    expect(main).toContain('\\documentclass')
    expect(main).toContain('\\input{chapters/intro}')
    expect(main).toContain('\\newcommand{\\R}')
    const intro = strFromU8(out['chapters/intro.tex'])
    expect(intro).not.toContain('\\documentclass')
    expect(intro).toContain('figures/plot.png')
    const again = filesToProject(out, 'p2', 'x')
    expect(Object.keys(again.project.files).sort()).toEqual(Object.keys(project.files).sort())
    const third = filesToProject(projectToFiles(again.project, again.data), 'p3', 'x')
    expect(third.project.files).toEqual(again.project.files)
    expect(JSON.stringify(again.project.files['chapters/intro.tex'])).toContain('"file":"figures/plot.png"')
  })

  it('moves files and rewrites references', () => {
    const { project, data } = filesToProject(overleafZip(), 'p1', 'thesis')
    movePath(project, 'figures/plot.png', 'img/plot.png', data)
    movePath(project, 'chapters', 'parts')
    expect(project.assets['img/plot.png']).toBeTruthy()
    expect(data['img/plot.png']).toBeTruthy()
    expect(JSON.stringify(project.files['main.tex'])).toContain('"file":"parts/intro.tex"')
    expect(JSON.stringify(project.files['parts/intro.tex'])).toContain('"file":"img/plot.png"')
    expect(uniquePath(project, 'main.tex')).not.toBe('main.tex')
  })

  it('builds the welcome project', () => {
    const entries = Object.fromEntries(Object.entries(WELCOME_FILES).map(([k, v]) => [k, strToU8(v)]))
    const { project } = filesToProject(entries, 'w', 'Welcome')
    expect(project.main).toBe('main.tex')
    expect(project.files['sections/notes.tex']).toBeTruthy()
  })
})
