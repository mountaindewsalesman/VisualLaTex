import { parseTheorems } from './envs'
import type { JSONContent } from '@tiptap/core'
import { SIZES, captionText, type DocSettings } from './latex-export'
import { colorFromLatex, mathColorsToEditor } from './texcolor'

/** a formula as the editor keeps it (MathLive's dialect) */
const mathTex = (latex: string) => mathColorsToEditor(latex)

/**
 * Best-effort LaTeX -> document converter. It understands the constructs the
 * exporter writes plus the most common hand-written ones; unknown commands keep
 * their text content.
 */

interface Style {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  code?: boolean
  link?: string
  color?: string
  size?: string
  tcase?: 'upper' | 'lower' | 'sc'
  /** the label of a description item (\item[label]) */
  dlabel?: boolean
}

const HEADING_LEVEL: Record<string, number> = {
  part: 1,
  chapter: 1,
  section: 1,
  subsection: 2,
  subsubsection: 3,
  paragraph: 3,
  subparagraph: 3,
}

const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'displaymath', 'eqnarray', 'eqnarray*', 'flalign', 'flalign*', 'alignat', 'alignat*'])

const SYMBOLS: Record<string, string> = {
  ldots: '…',
  dots: '…',
  textbackslash: '\\',
  textasciitilde: '~',
  textasciicircum: '^',
  LaTeX: 'LaTeX',
  TeX: 'TeX',
  LaTeXe: 'LaTeX2e',
  textendash: '–',
  textemdash: '—',
  S: '§',
  P: '¶',
  copyright: '©',
  textregistered: '®',
  texttrademark: '™',
  pounds: '£',
  euro: '€',
  quad: '\u2003',
  qquad: '\u2003\u2003',
  ss: 'ß',
  ae: 'æ',
  oe: 'œ',
  o: 'ø',
  aa: 'å',
}

/** environments kept verbatim: drawings, algorithms, bibliographies… */
const RAW_ENVS = new Set(['tikzpicture', 'tikzcd', 'circuitikz', 'pgfpicture', 'axis', 'scope', 'forest', 'picture', 'pspicture', 'xy', 'algorithm', 'algorithmic', 'algorithm2e', 'algorithmicx', 'thebibliography', 'filecontents', 'filecontents*', 'comment', 'tabu', 'tblr', 'longtblr', 'NiceTabular', 'NiceMatrix', 'chemfig', 'mdframed', 'frame', 'columns', 'overpic', 'asy', 'asydef', 'pycode', 'sagesilent', 'minted', 'tcblisting'])
/** environments whose body simply flows into the document */
const TRANSPARENT_ENVS = new Set(['minipage', 'multicols', 'multicols*', 'spacing', 'singlespace', 'onehalfspace', 'doublespace', 'adjustwidth', 'sloppypar', 'landscape', 'subfigure', 'subtable', 'small', 'footnotesize', 'scriptsize', 'tiny', 'large', 'Large', 'LARGE', 'huge', 'Huge', 'normalsize', 'samepage', 'otherlanguage', 'otherlanguage*', 'english', 'raggedright', 'RaggedRight', 'flushleft', 'linenumbers', 'refsection', 'titlepage', 'parcolumns', 'paracol', 'wrapfigure'])
/** block commands kept verbatim where they appear */
const RAW_BLOCK_CMDS = new Set(['tableofcontents', 'listoffigures', 'listoftables', 'printbibliography', 'bibliography', 'bibliographystyle', 'appendix', 'printindex', 'printglossaries', 'printglossary', 'frontmatter', 'mainmatter', 'backmatter', 'addbibresource', 'newtheorem', 'theoremstyle', 'pagenumbering', 'setcounter', 'addtocounter', 'pagestyle', 'thispagestyle', 'newgeometry', 'restoregeometry', 'twocolumn', 'onecolumn', 'renewcommand', 'newcommand', 'DeclareMathOperator', 'numberwithin', 'counterwithin', 'setlength', 'addtolength', 'hypersetup', 'captionsetup', 'includeonly', 'nocite', 'makeindex', 'makeglossaries', 'lstset', 'definecolor', 'linespread', 'onehalfspacing', 'doublespacing', 'singlespacing'])
/** inline commands kept verbatim (and rendered by the rawInline node) */
const RAW_INLINE_CMDS = new Set(['ref', 'eqref', 'autoref', 'cref', 'Cref', 'nameref', 'pageref', 'vref', 'cpageref', 'cite', 'citep', 'citet', 'parencite', 'textcite', 'autocite', 'footcite', 'citeauthor', 'citeyear', 'nocite', 'Cite', 'SI', 'si', 'num', 'qty', 'unit', 'ang', 'hl', 'highlight', 'todo', 'gls', 'glspl', 'Gls', 'acrshort', 'acrlong', 'acrfull', 'ac', 'acp', 'index', 'footnotemark', 'footnotetext', 'textsuperscript', 'textsubscript', 'mbox', 'makebox', 'fbox', 'framebox', 'colorbox', 'fcolorbox', 'raisebox', 'phantom', 'hphantom', 'vphantom', 'ensuremath', 'enquote', 'foreignlanguage', 'verb', 'lstinline', 'mintinline', 'cancel', 'hyperref', 'hypertarget', 'hyperlink', 'marginpar', 'xout', 'uuline', 'uwave', 'dashuline', 'dotuline', 'circled', 'textcircled', 'qrcode', 'faIcon', 'icon', 'today', 'thepage', 'pageref', 'chemfig', 'ce', 'pu'])

const IGNORE_WITH_ARG = new Set(['label', 'vspace', 'vspace*', 'hspace', 'hspace*', 'pagestyle', 'thispagestyle', 'setcounter', 'addtocounter', 'bibliographystyle', 'bibliography', 'usepackage', 'documentclass', 'setlength', 'addcontentsline', 'newcommand', 'renewcommand', 'geometry', 'hypersetup', 'graphicspath', 'linespread', 'setstretch', 'fontsize', 'definecolor'])
const IGNORE = new Set(['noindent', 'indent', 'centering', 'raggedright', 'raggedleft', 'medskip', 'bigskip', 'smallskip', 'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'normalfont', 'rmfamily', 'sffamily', 'ttfamily', 'upshape', 'mdseries', 'selectfont', 'hfill', 'vfill', 'protect', 'relax', 'null', 'appendix', 'frontmatter', 'mainmatter', 'backmatter', 'hline', 'toprule', 'midrule', 'bottomrule', 'nolinebreak', 'linebreak', 'sloppy', 'clearpage', 'cleardoublepage', 'FloatBarrier', 'onehalfspacing', 'doublespacing', 'singlespacing'])

function stripComments(src: string): string {
  const out: string[] = []
  let inVerb = false
  for (const line of src.split('\n')) {
    if (/\\begin\{(verbatim|lstlisting|minted)\}/.test(line)) inVerb = true
    if (inVerb) {
      out.push(line)
      if (/\\end\{(verbatim|lstlisting|minted)\}/.test(line)) inVerb = false
      continue
    }
    let cut = -1
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++
        continue
      }
      if (line[i] === '%') {
        cut = i
        break
      }
    }
    // a comment eats the newline too
    out.push(cut >= 0 ? line.slice(0, cut) + '\u0000' : line)
  }
  return out.join('\n').replace(/\u0000\n[ \t]*/g, '').replace(/\u0000/g, '')
}

/** Finds the index of the brace/bracket closing the one at `start`. */
function matchClose(s: string, start: number, open = '{', close = '}'): number {
  let depth = 0
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return s.length
}

function findEnvEnd(s: string, from: number, name: string): { bodyEnd: number; after: number } {
  const esc = name.replace(/[*]/g, '\\*')
  const re = new RegExp(`\\\\(begin|end)\\{${esc}\\}`, 'g')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    if (m[1] === 'begin') depth++
    else if (--depth === 0) return { bodyEnd: m.index, after: m.index + m[0].length }
  }
  return { bodyEnd: s.length, after: s.length }
}

/** Splits `s` at top level (outside braces and environments) on `sep`. */
function splitTop(s: string, sep: RegExp): string[] {
  const parts: string[] = []
  let depth = 0
  let envDepth = 0
  let last = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      if (s.startsWith('\\begin{', i)) envDepth++
      else if (s.startsWith('\\end{', i)) envDepth--
      if (depth === 0 && envDepth === 0) {
        sep.lastIndex = 0
        const m = sep.exec(s.slice(i))
        if (m && m.index === 0) {
          parts.push(s.slice(last, i))
          i += m[0].length - 1
          last = i + 1
          continue
        }
      }
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (depth === 0 && envDepth === 0 && sep.source === '&' && c === '&') {
      parts.push(s.slice(last, i))
      last = i + 1
    }
  }
  parts.push(s.slice(last))
  return parts
}


export interface ColSpec {
  align: 'left' | 'center' | 'right' | 'justify'
  pw: string | null
  bl: boolean
  br: boolean
}

/** A tabular column spec ("|l|c|p{3cm}|", "*{3}{c}") as one entry per column; rules are kept on the left side of a column (the last one also on its right). */
export function parseColSpec(spec: string): ColSpec[] {
  const cols: ColSpec[] = []
  let rule = false
  const expand = (t: string): string => t.replace(/\*\{(\d+)\}\{([^{}]*)\}/g, (_m, n, sub) => sub.repeat(Number(n)))
  const t = expand(expand(spec))
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '|') rule = true
    else if (c === '@' || c === '!' || c === '>' || c === '<') {
      if (t[i + 1] === '{') i = matchClose(t, i + 1)
    } else if (c === 'p' || c === 'm' || c === 'b' || c === 'X' || c === 'l' || c === 'c' || c === 'r' || c === 'L' || c === 'C' || c === 'R') {
      let pw: string | null = null
      if ((c === 'p' || c === 'm' || c === 'b') && t[i + 1] === '{') {
        const e = matchClose(t, i + 1)
        pw = t.slice(i + 2, e).trim()
        i = e
      }
      const align = c === 'l' || c === 'L' ? 'left' : c === 'c' || c === 'C' ? 'center' : c === 'r' || c === 'R' ? 'right' : 'justify'
      cols.push({ align, pw, bl: rule, br: false })
      rule = false
    }
  }
  if (cols.length && rule) cols[cols.length - 1].br = true
  return cols
}

/** \\multicolumn{n}{spec}{text}; the spec may hold braces (|p{2cm}|) */
function parseMulticolumn(txt: string): { span: number; spec: string; body: string } | null {
  const m = /^\\multicolumn\s*\{(\d+)\}\s*\{/.exec(txt)
  if (!m) return null
  const s0 = m[0].length - 1
  const s1 = matchClose(txt, s0)
  const rest = txt.slice(s1 + 1)
  const b0 = rest.search(/\{/)
  if (b0 < 0 || rest.slice(0, b0).trim()) return null
  const b1 = matchClose(rest, b0)
  if (rest.slice(b1 + 1).trim()) return null
  return { span: parseInt(m[1]), spec: txt.slice(s0 + 1, s1), body: rest.slice(b0 + 1, b1) }
}

/**
 * The rules of a row's lead-in (\hline, \cline, booktabs' \toprule, \midrule, \bottomrule, \cmidrule, \addlinespace), as the
 * row's rule tokens (tables.ts), the \cline ranges, and what is left of the row.
 */
function leadRules(row: string): { rules: string[]; clines: string[]; rest: string } {
  const rules: string[] = []
  const clines: string[] = []
  let rest = row
  const arg = (s: string | undefined) => (s ?? '').replace(/\s+/g, '')
  for (;;) {
    const m = /^\s*\\(hline|toprule|midrule|bottomrule|cline|cmidrule|addlinespace|morecmidrules)(?![a-zA-Z])\s*(?:\[([^\]]*)\])?\s*(?:\(([^)]*)\))?\s*/.exec(rest)
    if (!m) break
    rest = rest.slice(m[0].length)
    let range = ''
    if (m[1] === 'cline' || m[1] === 'cmidrule') {
      const r = /^\{([^}]*)\}/.exec(rest)
      if (r) {
        range = r[1].trim()
        rest = rest.slice(r[0].length)
      }
    }
    const w = arg(m[2])
    if (m[1] === 'cline') {
      clines.push(range)
      if (!rules.includes('c')) rules.push('c')
    } else if (m[1] === 'cmidrule') {
      const t = arg(m[3])
      if (/^\d+(-\d+)?$/.test(range)) rules.push(`cm:${range}${t || w ? `:${t}` : ''}${w ? `:${w}` : ''}`)
    } else if (m[1] === 'addlinespace') rules.push(w ? `add:${w}` : 'add')
    else if (m[1] !== 'morecmidrules') {
      const k = m[1] === 'hline' ? 'h' : m[1] === 'toprule' ? 'top' : m[1] === 'midrule' ? 'mid' : 'bot'
      rules.push(w && k !== 'h' ? `${k}:${w}` : k)
    }
  }
  return { rules, clines, rest }
}

function stylesToMarks(st: Style): JSONContent['marks'] {
  const marks: NonNullable<JSONContent['marks']> = []
  if (st.bold) marks.push({ type: 'bold' })
  if (st.italic) marks.push({ type: 'italic' })
  if (st.underline) marks.push({ type: 'underline' })
  if (st.strike) marks.push({ type: 'strike' })
  if (st.code) marks.push({ type: 'code' })
  if (st.link) marks.push({ type: 'link', attrs: { href: st.link } })
  if (st.tcase) marks.push({ type: 'textCase', attrs: { case: st.tcase } })
  if (st.dlabel) marks.push({ type: 'descLabel' })
  if (st.color || st.size) marks.push({ type: 'textStyle', attrs: { color: st.color ?? null, fontSize: st.size ?? null } })
  return marks.length ? marks : undefined
}

class Parser {
  blocks: JSONContent[] = []
  inlineBuf: JSONContent[] = []
  align: string | null = null
  /** text that follows a display or list without a blank line continues the paragraph (no indent) */
  cont = false
  meta: {
    title?: string
    author?: string
    date?: string
    /** amsart and friends set the abstract after the title, wherever it is written */
    ams?: boolean
    titled?: boolean
    /** an abstract met before \\maketitle in an ams class, moved after the title there */
    abstract?: JSONContent
  }

  constructor(meta: Parser['meta']) {
    this.meta = meta
  }

  flush() {
    // trim whitespace at paragraph edges
    const buf = this.inlineBuf
    while (buf.length && buf[0].type === 'text' && !buf[0].text!.trim()) buf.shift()
    while (buf.length && buf[buf.length - 1].type === 'text' && !buf[buf.length - 1].text!.trim()) buf.pop()
    if (buf.length && buf[0].type === 'text') buf[0].text = buf[0].text!.replace(/^\s+/, '')
    const lastT = buf[buf.length - 1]
    if (lastT && lastT.type === 'text') lastT.text = lastT.text!.replace(/\s+$/, '')
    if (buf.length) {
      const attrs = { ...(this.align ? { textAlign: this.align } : {}), ...(this.cont ? { cont: true } : {}) }
      this.blocks.push({ type: 'paragraph', attrs: Object.keys(attrs).length ? attrs : undefined, content: buf })
      this.cont = false
    }
    this.inlineBuf = []
  }

  pushBlock(b: JSONContent) {
    this.flush()
    this.blocks.push(b)
    this.cont = b.type === 'mathDisplay'
  }

  /** an inline node other than text, with the marks of the text around it (a coloured formula, a bold \\cite…) */
  atom(n: JSONContent, st: Style) {
    const marks = stylesToMarks(st)
    this.inlineBuf.push(marks ? { ...n, marks } : n)
  }

  raw(latex: string, inlineOnly: boolean, st: Style = {}) {
    if (inlineOnly) this.atom({ type: 'rawInline', attrs: { latex } }, st)
    else this.pushBlock({ type: 'rawBlock', attrs: { latex } })
  }

  /** \label right after a heading, figure or equation belongs to it */
  label(key: string, inlineOnly: boolean) {
    const last = this.blocks[this.blocks.length - 1]
    const onlySpace = this.inlineBuf.every((n) => n.type === 'text' && !n.text!.trim())
    if (!inlineOnly && onlySpace && last && ['heading', 'figure', 'mathDisplay'].includes(last.type!) && !last.attrs?.label) {
      last.attrs = { ...(last.attrs ?? {}), label: key }
      this.inlineBuf = []
      return
    }
    this.inlineBuf.push({ type: 'rawInline', attrs: { latex: `\\label{${key}}` } })
  }

  text(t: string, st: Style) {
    if (!t) return
    const marks = stylesToMarks(st)
    const last = this.inlineBuf[this.inlineBuf.length - 1]
    if (last && last.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(marks)) {
      // TeX reads a run of spaces (a line end and the next line's indentation) as one
      last.text += /[ \t]$/.test(last.text!) ? t.replace(/^[ \t]+/, '') : t
    }
    else this.inlineBuf.push({ type: 'text', text: t, ...(marks ? { marks } : {}) })
  }

  /** Parses `src` into inline nodes only (used for command arguments). */
  inline(src: string, st: Style): JSONContent[] {
    const sub = new Parser(this.meta)
    sub.parse(src, st, true)
    const out = [...sub.blocks.flatMap((b) => b.content ?? []), ...sub.inlineBuf]
    return out.filter((n) => n.type !== 'text' || n.text)
  }

  /**
   * \@author as article.cls sets it: one tabular column per \and (the authorCol mark), the \and kept between
   * them as a raw command the stylesheet spaces (1em plus .17fil).
   */
  authorColumns(src: string): JSONContent[] {
    const parts = splitTop(src, /\\and(?![a-zA-Z])/)
    const out: JSONContent[] = []
    parts.forEach((part, i) => {
      if (i) out.push({ type: 'rawInline', attrs: { latex: '\\and' } })
      const nodes = this.inlineTrim(part, {})
      for (const n of nodes) out.push({ ...n, marks: [...(n.marks ?? []), { type: 'authorCol' }] })
    })
    return out
  }

  /** Inline nodes with surrounding whitespace removed (headings, cells…). */
  inlineTrim(src: string, st: Style): JSONContent[] {
    const out = this.inline(src, st)
    if (out[0]?.type === 'text') out[0] = { ...out[0], text: out[0].text!.replace(/^\s+/, '') }
    const l = out[out.length - 1]
    if (l?.type === 'text') out[out.length - 1] = { ...l, text: l.text!.replace(/\s+$/, '') }
    return out.filter((n) => n.type !== 'text' || n.text)
  }

  subBlocks(src: string, st: Style = {}, align: string | null = this.align): JSONContent[] {
    const sub = new Parser(this.meta)
    sub.align = align
    sub.parse(src, st, false)
    sub.flush()
    return sub.blocks
  }

  parse(s: string, st0: Style, inlineOnly: boolean) {
    let st: Style = { ...st0 }
    let i = 0
    const readArg = (): string => {
      while (i < s.length && /\s/.test(s[i])) i++
      if (s[i] === '{') {
        const end = matchClose(s, i)
        const arg = s.slice(i + 1, end)
        i = end + 1
        return arg
      }
      if (s[i] === '\\') {
        const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i))!
        i += m[0].length
        return m[0]
      }
      return s[i++] ?? ''
    }
    const readOpt = (): string | null => {
      let j = i
      while (j < s.length && /[ \t]/.test(s[j])) j++
      if (s[j] !== '[') return null
      const end = matchClose(s, j, '[', ']')
      i = end + 1
      return s.slice(j + 1, end)
    }
    const star = () => {
      if (s[i] === '*') {
        i++
        return true
      }
      return false
    }

    while (i < s.length) {
      const c = s[i]
      // paragraph break
      if (c === '\n') {
        const m = /^\n[ \t]*\n\s*/.exec(s.slice(i))
        if (m) {
          if (!inlineOnly) {
            this.flush()
            this.cont = false
          } else this.text(' ', st)
          i += m[0].length
        } else {
          this.text(' ', st)
          i++
        }
        continue
      }
      if (c === '$') {
        if (s[i + 1] === '$') {
          const end = s.indexOf('$$', i + 2)
          const tex = s.slice(i + 2, end < 0 ? s.length : end).trim()
          i = end < 0 ? s.length : end + 2
          if (inlineOnly) this.atom({ type: 'mathInline', attrs: { latex: mathTex(tex) } }, st)
          else this.pushBlock({ type: 'mathDisplay', attrs: { latex: mathTex(tex) } })
        } else {
          let j = i + 1
          while (j < s.length && s[j] !== '$') j += s[j] === '\\' ? 2 : 1
          this.atom({ type: 'mathInline', attrs: { latex: mathTex(s.slice(i + 1, j).trim()) } }, st)
          i = j + 1
        }
        continue
      }
      if (c === '{') {
        const end = matchClose(s, i)
        const inner = s.slice(i + 1, end)
        i = end + 1
        if (!inlineOnly && /\\includegraphics/.test(inner)) {
          const align = /\\raggedright/.test(inner) ? 'left' : /\\raggedleft/.test(inner) ? 'right' : 'center'
          this.flush()
          for (const b of this.subBlocks(inner, st)) {
            if (b.type === 'figure') b.attrs = { ...b.attrs, align }
            this.blocks.push(b)
          }
          continue
        }
        // a tabular in a group of its own with declarations before it ({\\small\\begin{tabular}…}): the tabular, in that size
        if (!inlineOnly && /^\s*(\\[a-zA-Z]+\s*)*\\begin\{(tabular|tabularx|array)\}[\s\S]*\\end\{\2\}\s*$/.test(inner)) {
          this.flush()
          this.blocks.push(...this.subBlocks(inner, st))
          continue
        }
        // a group may contain size switches that only apply inside it
        const nodes = this.inline(inner, st)
        this.inlineBuf.push(...nodes)
        continue
      }
      if (c === '}') {
        i++
        continue
      }
      if (c === '~') {
        this.text('\u00a0', st)
        i++
        continue
      }
      if (c === '-' && !st.code && s.startsWith('---', i)) {
        this.text('—', st)
        i += 3
        continue
      }
      if (c === '-' && !st.code && s.startsWith('--', i)) {
        this.text('–', st)
        i += 2
        continue
      }
      if (c === '`' && !st.code && s[i + 1] === '`') {
        this.text('“', st)
        i += 2
        continue
      }
      if (c === "'" && !st.code && s[i + 1] === "'") {
        this.text('”', st)
        i += 2
        continue
      }
      // OT1 position 0x27 is the right quote, 0x60 the left quote (not in \texttt)
      if ((c === "'" || c === '`') && !st.code) {
        this.text(c === "'" ? '’' : '‘', st)
        i++
        continue
      }
      if (c === '\\') {
        const m = /^\\([a-zA-Z]+\*?|.)/s.exec(s.slice(i))
        if (!m) {
          i++
          continue
        }
        const start = i
        let name = m[1]
        i += m[0].length
        if (name.endsWith('*') && !['section*', 'subsection*', 'subsubsection*', 'chapter*', 'vspace*', 'hspace*', 'paragraph*'].includes(name)) {
          name = name.slice(0, -1)
          i--
        }
        const bare = name.replace(/\*$/, '')
        // TeX swallows the spaces after a control word
        let swallowed = false
        if (/^[a-zA-Z]/.test(name)) {
          const sp = /^[ \t]*(\n(?![ \t]*\n))?[ \t]*/.exec(s.slice(i))
          if (sp) i += sp[0].length
          swallowed = !!sp?.[0]
        }
        /** reads the [..] and {..} arguments that directly follow, returns the verbatim command */
        const grabArgs = (maxArgs = 9) => {
          let n = 0
          for (;;) {
            let j = i
            while (j < s.length && /[ \t]/.test(s[j])) j++
            if (s[j] === '[' && n === 0) {
              i = matchClose(s, j, '[', ']') + 1
              continue
            }
            if (s[j] === '{' && n < maxArgs) {
              i = matchClose(s, j) + 1
              n++
              continue
            }
            break
          }
          return { latex: s.slice(start, i).replace(/\s+$/, ''), args: n }
        }
        if (name === 'label') {
          this.label(readArg().trim(), inlineOnly)
          continue
        }
        const midParagraph = () => this.inlineBuf.some((n) => n.type !== 'text' || n.text!.trim())
        if ((name === 'vspace' || name === 'vspace*' || name === 'addvspace') && (inlineOnly || midParagraph())) {
          // inside a paragraph LaTeX adds the space after the current line; keep it in the text
          this.atom({ type: 'rawInline', attrs: { latex: grabArgs(1).latex } }, st)
          continue
        }
        if (name === 'vspace' || name === 'vspace*' || name === 'addvspace') {
          const amount = readArg().trim()
          this.pushBlock({ type: 'vspace', attrs: { cmd: name, amount } })
          continue
        }
        if ((name === 'bigskip' || name === 'medskip' || name === 'smallskip' || name === 'vfill') && !inlineOnly) {
          this.pushBlock({ type: 'vspace', attrs: { cmd: name, amount: '1em' } })
          continue
        }
        if (/^[gex]?def$/.test(name) && !inlineOnly) {
          // \def\name#1#2{…} in the body: a definition, kept as written; its uses are kept verbatim too
          const m = /^\s*\\([a-zA-Z@]+)([^{]*)\{/.exec(s.slice(i))
          if (m) {
            const close = matchClose(s, i + m[0].length - 1)
            i = close + 1
            macroNames.add(m[1])
            macroArity.set(m[1], (m[2].match(/#\d/g) ?? []).length)
            this.raw(s.slice(start, i), false)
            continue
          }
        }
        if (RAW_BLOCK_CMDS.has(name) && !inlineOnly) {
          const { latex } = grabArgs(name === 'newcommand' || name === 'renewcommand' ? 2 : name === 'setcounter' || name === 'setlength' || name === 'addtocounter' || name === 'newtheorem' || name === 'definecolor' ? 3 : 2)
          noteTabularSettings(latex)
          // group consecutive set-up commands into one block
          const last = this.blocks[this.blocks.length - 1]
          const blankBuf = this.inlineBuf.every((n) => n.type === 'text' && !n.text!.trim())
          if (last?.type === 'rawBlock' && blankBuf && !/\\(tableofcontents|printbibliography|list|appendix|frontmatter|mainmatter|backmatter)/.test(latex + last.attrs!.latex))
          {
            last.attrs = { latex: `${last.attrs!.latex}\n${latex}` }
            this.inlineBuf = []
          }
          else this.raw(latex, false)
          continue
        }
        if (theoremCmds.has(name)) {
          // \problem, \sol[note]: starts the theorem with a run-in head, as \begin{problem} would
          const opt = s[i] === '[' ? readOpt() : null
          const latex = `\\${name}${opt !== null ? `[${opt}]` : ''}`
          if (!inlineOnly) this.flush()
          this.inlineBuf.push({ type: 'rawInline', attrs: { latex } })
          while (i < s.length && /\s/.test(s[i])) i++
          continue
        }
        if (RAW_INLINE_CMDS.has(name.replace(/\*$/, '')) || macroNames.has(name)) {
          if (name === 'verb' || name === 'lstinline') {
            // \verb|x| style delimiters
            const d = s[i] === '[' ? null : s[i]
            if (d && d !== '{') {
              const e2 = s.indexOf(d, i + 1)
              i = e2 < 0 ? s.length : e2 + 1
              this.atom({ type: 'rawInline', attrs: { latex: s.slice(start, i) } }, st)
              continue
            }
          }
          const { latex, args } = grabArgs(name === 'SI' || name === 'qty' || name === 'colorbox' || name === 'hyperref' || name === 'href' || name === 'raisebox' ? 2 : name === 'fcolorbox' ? 3 : macroArity.get(name) ?? 1)
          this.atom({ type: 'rawInline', attrs: { latex } }, st)
          if (!args && swallowed) this.text(' ', st)
          continue
        }

        if (name === 'newline') {
          if (inlineOnly || this.inlineBuf.length) this.inlineBuf.push({ type: 'hardBreak' })
          continue
        }
        if (name === '\\') {
          const opt = readOpt()
          const blank = this.inlineBuf.every((n) => n.type === 'text' && !n.text!.trim())
          if (opt && opt.trim() && !inlineOnly && blank) {
            // \\[2em] between paragraphs is just vertical space
            this.inlineBuf = []
            this.pushBlock({ type: 'vspace', attrs: { cmd: 'vspace', amount: opt.trim() } })
            continue
          }
          if (inlineOnly || this.inlineBuf.length) this.inlineBuf.push({ type: 'hardBreak' })
          continue
        }
        if (name === '[') {
          const end = s.indexOf('\\]', i)
          const tex = s.slice(i, end < 0 ? s.length : end).trim()
          i = end < 0 ? s.length : end + 2
          if (inlineOnly) this.atom({ type: 'mathInline', attrs: { latex: mathTex(tex) } }, st)
          else this.pushBlock({ type: 'mathDisplay', attrs: { latex: mathTex(tex) } })
          continue
        }
        if (name === '(') {
          const end = s.indexOf('\\)', i)
          this.atom({ type: 'mathInline', attrs: { latex: mathTex(s.slice(i, end < 0 ? s.length : end).trim()) } }, st)
          i = end < 0 ? s.length : end + 2
          continue
        }
        if (name.length === 1 && !/[a-zA-Z]/.test(name)) {
          // escaped specials and spacing commands
          if ('&%$#_{}'.includes(name)) this.text(name, st)
          else if (name === ' ' || name === ',' || name === ';' || name === ':') this.text(' ', st)
          else if (name === '\n') this.text(' ', st)
          else if ("'`^\"~=.".includes(name)) readArg() // accents: keep the base letter
          continue
        }
        if (bare in HEADING_LEVEL && !inlineOnly) {
          const starred = star() || name.endsWith('*')
          readOpt()
          const arg = readArg()
          const attrs: Record<string, unknown> = { level: HEADING_LEVEL[bare] }
          if (!['section', 'subsection', 'subsubsection'].includes(bare)) attrs.cmd = bare
          if (starred) attrs.star = true
          this.pushBlock({ type: 'heading', attrs, content: this.inlineTrim(arg, {}) })
          continue
        }
        if (name === 'title' || name === 'author' || name === 'date') {
          readOpt()
          this.meta[name] = readArg()
          continue
        }
        if (name === 'maketitle' && !inlineOnly) {
          // \maketitle stays \maketitle on export: the title, author and date blocks are marked as its parts
          const noDate = this.meta.date !== undefined && this.meta.date.trim() === ''
          const autoDate = this.meta.date === undefined && !amsDate
          this.pushBlock({ type: 'title', attrs: { maketitle: true, ...(noDate ? { nodate: true } : {}), ...(autoDate ? { autodate: true } : {}) }, content: this.inlineTrim(this.meta.title ?? '', {}) })
          if (this.meta.author)
            this.pushBlock({ type: 'paragraph', attrs: { textAlign: 'center', role: 'author' }, content: this.authorColumns(this.meta.author) })
          if (this.meta.date !== undefined && this.meta.date.trim() !== '')
            this.pushBlock({ type: 'paragraph', attrs: { textAlign: 'center', role: 'date' }, content: this.inline(this.meta.date, {}) })
          else if (this.meta.date === undefined && !amsDate)
            this.pushBlock({ type: 'paragraph', attrs: { textAlign: 'center', role: 'date' }, content: [{ type: 'rawInline', attrs: { latex: '\\today' } }] })
          const abs = this.meta.abstract
          if (abs && this.blocks.includes(abs)) {
            this.blocks.splice(this.blocks.indexOf(abs), 1)
            this.blocks.push({ ...abs, attrs: { ...abs.attrs, beforeTitle: true } })
          }
          this.meta.abstract = undefined
          this.meta.titled = true
          continue
        }
        if (name === 'begin') {
          const env = readArg().trim()
          const { bodyEnd, after } = findEnvEnd(s, i, env)
          const body = s.slice(i, bodyEnd)
          i = after
          this.env(env, body, st, inlineOnly, s.slice(start, after))
          // text right after the environment continues the paragraph (no indent), except after
          // amsthm's theorems and proofs, which end with \\@endpefalse
          const thm = amsthm && (theoremCmds.has(env.replace(/\*$/, '')) || /^proof\*?$/.test(env))
          if (!inlineOnly && !thm && !/^(document|center|flushleft|flushright|minipage|multicols)$/.test(env)) this.cont = true
          continue
        }
        if (name === 'end') {
          readArg()
          continue
        }
        if ((name === 'newpage' || name === 'pagebreak' || name === 'clearpage' || name === 'cleardoublepage') && !inlineOnly) {
          readOpt()
          this.pushBlock({ type: 'pageBreak' })
          continue
        }
        if (name === 'par') {
          if (!inlineOnly) {
            this.flush()
            this.cont = false
          }
          continue
        }
        if ((name === 'hrule' || name === 'rule') && !inlineOnly) {
          if (name === 'rule') {
            readOpt()
            readArg()
            readArg()
          }
          this.pushBlock({ type: 'horizontalRule' })
          continue
        }
        if (name === 'includegraphics') {
          const opt = readOpt()
          const raw = readArg().trim()
          // width=<fraction>\linewidth is the figure's width attribute (resizable); other sizes (height=,
          // scale=, lengths, the natural size) are kept as graphicx's options
          const o = (opt ?? '').trim()
          const w = /^width\s*=\s*([\d.]*)\s*\\(linewidth|textwidth|columnwidth)\s*$/.exec(o)
          const file = resolveImage(raw) ?? raw
          const fig: JSONContent = { type: 'figure', attrs: { file, name: file.split('/').pop(), width: w ? Math.min(1, parseFloat(w[1] || '1')) : 0.6, opts: w ? null : o } }
          if (inlineOnly) this.text(`[${raw}]`, st)
          else this.pushBlock(fig)
          continue
        }
        if ((name === 'input' || name === 'include' || name === 'subfile' || name === 'subfileinclude' || name === 'import' || name === 'subimport') && !inlineOnly) {
          let raw: string
          if (name === 'import' || name === 'subimport') raw = readArg().trim() + readArg().trim()
          else if (s[i] === '{') raw = readArg().trim()
          else {
            const w = /^\S+/.exec(s.slice(i))?.[0] ?? ''
            i += w.length
            raw = w
          }
          this.pushBlock({ type: 'include', attrs: { file: resolveInput(raw), cmd: name === 'subimport' || name === 'import' ? 'input' : name } })
          continue
        }
        const style = (patch: Style) => {
          const nodes = this.inline(readArg(), { ...st, ...patch })
          this.inlineBuf.push(...nodes)
        }
        switch (name) {
          case 'textsc':
            style({ tcase: 'sc' })
            continue
          case 'desclabel': // internal: the label of \item[label] in a description
            style({ dlabel: true })
            continue
          case 'MakeUppercase':
          case 'MakeTextUppercase':
          case 'uppercase':
            style({ tcase: 'upper' })
            continue
          case 'MakeLowercase':
          case 'MakeTextLowercase':
          case 'lowercase':
            style({ tcase: 'lower' })
            continue
          case 'scshape':
            st = { ...st, tcase: 'sc' }
            continue
          case 'textbf':
          case 'mathbf':
            style({ bold: true })
            continue
          case 'textit':
          case 'emph':
          case 'textsl':
            style({ italic: true })
            continue
          case 'underline':
          case 'uline':
          case 'ul':
            style({ underline: true })
            continue
          case 'sout':
          case 'st':
            style({ strike: true })
            continue
          case 'texttt':
          case 'verb':
            style({ code: true })
            continue
          case 'textrm':
          case 'textnormal':
          case 'textsf':
          case 'textup':
          case 'mbox':
          case 'text':
          case 'hbox':
          case 'makebox':
            readOpt()
            style({})
            continue
          case 'textcolor': {
            const model = readOpt()
            const col = colorFromLatex(model, readArg())
            style(col ? { color: col } : {})
            continue
          }
          case 'color': {
            // the declaration: the rest of the group is in the colour
            const model = readOpt()
            const col = colorFromLatex(model, readArg())
            if (col) st = { ...st, color: col }
            continue
          }
          case 'href': {
            const url = readArg()
            style({ link: url.replace(/\\([%#])/g, '$1') })
            continue
          }
          case 'url': {
            const url = readArg()
            this.text(url, { ...st, link: url })
            continue
          }
          case 'footnote':
          case 'thanks': {
            readOpt()
            this.atom({ type: 'footnote', attrs: { latex: readArg().trim(), ...(name === 'thanks' ? { thanks: true } : {}) } }, st)
            continue
          }
          case 'bfseries':
            st = { ...st, bold: true }
            continue
          case 'itshape':
          case 'em':
          case 'slshape':
            st = { ...st, italic: true }
            continue
          case 'item':
            readOpt()
            continue
        }
        const size = SIZES.find((x) => x.cmd === name)
        if (size) {
          st = { ...st, size: size.cmd === 'normalsize' ? undefined : `${size.em}em` }
          continue
        }
        if (name in SYMBOLS) {
          if (s[i] === '{' && s[i + 1] === '}') i += 2
          this.text(SYMBOLS[name], st)
          continue
        }
        if (IGNORE_WITH_ARG.has(name)) {
          readOpt()
          readArg()
          if (name === 'setlength' || name === 'setcounter' || name === 'addtocounter' || name === 'newcommand' || name === 'renewcommand' || name === 'definecolor' || name === 'fontsize') {
            readOpt()
            readArg()
            if (name === 'definecolor') readArg()
          }
          continue
        }
        if (IGNORE.has(name)) continue
        // Unknown command: keep the text of a following {argument}, if any.
        if (s[i] === '{') {
          const nodes = this.inline(readArg(), st)
          this.inlineBuf.push(...nodes)
        }
        continue
      }
      // plain text run
      let j = i
      while (j < s.length && !'\\${}~\n-`\''.includes(s[j])) j++
      if (j === i) j = i + 1
      this.text(s.slice(i, j).replace(/[ \t]+/g, ' '), st)
      i = j
    }
  }

  env(env: string, body: string, st: Style, inlineOnly: boolean, raw = '') {
    const base = env.replace(/\*$/, '')
    if (MATH_ENVS.has(env)) {
      const label = /\\label\{([^}]*)\}/.exec(body)?.[1]
      // in the amsmath alignments each row is numbered unless it says \\notag or \\nonumber: those stay (display.ts reads them)
      const rowNumbers = ['align', 'gather', 'flalign', 'alignat', 'eqnarray'].includes(base)
      let tex = body.replace(/\\label\{[^}]*\}/g, '')
      if (!rowNumbers) tex = tex.replace(/\\nonumber|\\notag/g, '')
      tex = tex.trim()
      if (base === 'align' || base === 'eqnarray' || base === 'flalign' || base === 'alignat') tex = `\\begin{aligned}${tex}\\end{aligned}`
      else if (base === 'gather') tex = `\\begin{gathered}${tex}\\end{gathered}`
      else if (base === 'multline') tex = `\\begin{gathered}${tex}\\end{gathered}`
      // the amsmath alignments are set by TeX's rules for display alignments (display.ts): keep which one it was
      const multi = ['align', 'gather', 'multline', 'flalign', 'alignat', 'eqnarray'].includes(base) ? { env: base } : {}
      tex = mathTex(tex)
      if (inlineOnly) this.atom({ type: 'mathInline', attrs: { latex: tex } }, st)
      else this.pushBlock({ type: 'mathDisplay', attrs: { latex: tex, numbered: !env.endsWith('*') && base !== 'displaymath', ...(label ? { label } : {}), ...multi } })
      return
    }
    if (RAW_ENVS.has(env) || RAW_ENVS.has(base)) {
      this.raw(raw || `\\begin{${env}}${body}\\end{${env}}`, inlineOnly, st)
      return
    }
    if (inlineOnly) {
      this.inlineBuf.push(...this.inline(body, st))
      return
    }
    switch (base) {
      case 'document':
        this.flush()
        this.parse(body, st, false)
        this.flush()
        return
      case 'itemize':
      case 'enumerate':
      case 'description': {
        const items = splitTop(body, /\\item(?![a-zA-Z])/g).slice(1)
        const content = items.map((it) => {
          let txt = it
          const opt = /^\s*\[([^\]]*)\]/.exec(txt)
          // \item[label]: a description's label is bold, then \labelsep (set by the list, so the space after ] goes);
          // in itemize and enumerate it replaces the label
          let lbl: string | undefined
          if (opt && base === 'description') txt = `\\desclabel{${opt[1]}}` + txt.slice(opt[0].length).replace(/^\s+/, '')
          else if (opt) {
            lbl = opt[1]
            txt = txt.slice(opt[0].length)
          }
          const blocks = this.subBlocks(txt, st, null)
          return { type: 'listItem', ...(lbl !== undefined ? { attrs: { lbl } } : {}), content: blocks.length ? blocks : [{ type: 'paragraph' }] }
        })
        // a list begun in a paragraph (no blank line before \\begin) is in horizontal mode: \\@trivlist adds \\partopsep only
        // when the list starts in vertical mode
        const hm = this.inlineBuf.some((n) => n.type !== 'text' || !!n.text!.trim())
        const attrs = { ...(base === 'description' ? { desc: true } : {}), ...(hm ? { hm: true } : {}) }
        if (content.length) this.pushBlock({ type: base === 'enumerate' ? 'orderedList' : 'bulletList', ...(Object.keys(attrs).length ? { attrs } : {}), content })
        return
      }
      case 'center':
      case 'flushright':
      case 'flushleft': {
        const align = base === 'center' ? 'center' : base === 'flushright' ? 'right' : 'left'
        this.flush()
        const blocks = this.subBlocks(body, st, align).map((b) =>
          b.type === 'paragraph' || b.type === 'heading' ? { ...b, attrs: { ...(b.attrs ?? {}), textAlign: align } } : b,
        )
        // the exporter writes titles as centered \LARGE\bfseries paragraphs
        for (const b of blocks) {
          const only = b.content?.length === 1 ? b.content[0] : null
          if (b.type === 'paragraph' && only?.type === 'text' && only.marks?.some((m) => m.type === 'bold') && only.marks?.some((m) => m.type === 'textStyle' && m.attrs?.fontSize === '1.728em')) {
            b.type = 'title'
            only.marks = undefined
            if (align === 'center') b.attrs = {}
          }
        }
        this.blocks.push(...blocks)
        return
      }
      case 'quote':
      case 'quotation':
      case 'verse': {
        const hm = this.inlineBuf.some((n) => n.type !== 'text' || !!n.text!.trim())
        const blocks = this.subBlocks(body, st, null)
        const attrs = { ...(base !== 'quote' ? { kind: base } : {}), ...(hm ? { hm: true } : {}) }
        this.pushBlock({ type: 'blockquote', ...(Object.keys(attrs).length ? { attrs } : {}), content: blocks.length ? blocks : [{ type: 'paragraph' }] })
        return
      }
      case 'verbatim':
      case 'lstlisting':
      case 'minted': {
        let code = body.replace(/^\s*\n/, '').replace(/\n\s*$/, '')
        if (base === 'minted') code = code.replace(/^\{[^}]*\}\n?/, '')
        this.pushBlock({ type: 'codeBlock', content: code ? [{ type: 'text', text: code }] : undefined })
        return
      }
      case 'figure':
      case 'table':
      case 'wrapfigure': {
        if (base === 'table' && /\\begin\{(tabular|tabularx|array)\}/.test(body) && !/\\includegraphics|\\begin\{subfigure\}|\\subfloat|\\begin\{longtable\}/.test(body)) {
          let inner = body.replace(/^\s*\[[^\]]*\]/, '')
          const tLabel = /\\label\{([^}]*)\}/.exec(inner)?.[1]
          let tCap: string | null = null
          let capPos = 'below'
          const tc = /\\caption(?:\[[^\]]*\])?\{/.exec(inner)
          if (tc) {
            const tabAt = inner.search(/\\begin\{(tabular|tabularx|array)\}/)
            capPos = tabAt >= 0 && tc.index < tabAt ? 'above' : 'below'
            const cs = tc.index + tc[0].length - 1
            const ce = matchClose(inner, cs)
            tCap = inner.slice(cs + 1, ce).replace(/\\label\{[^}]*\}/g, '').trim()
            inner = inner.slice(0, tc.index) + inner.slice(ce + 1)
          }
          inner = inner.replace(/\\label\{[^}]*\}/g, '')
          const centered = /\\centering/.test(inner)
          const blocks = this.subBlocks(inner, st, centered ? 'center' : 'left')
          const tbl = blocks.find((x) => x.type === 'table')
          if (tbl) {
            tbl.attrs = { ...tbl.attrs, float: true, fps: /^\s*\[([^\]]*)\]/.exec(body)?.[1].trim() ?? '', ...(tCap !== null ? { caption: captionText(tCap), cappos: capPos } : {}), ...(tLabel ? { label: tLabel } : {}) }
            this.flush()
            this.blocks.push(tbl)
            return
          }
        }
        if (!/\\includegraphics|\\begin\{(tabular|tabularx|longtable|array)\}/.test(body) || /\\begin\{subfigure\}|\\subfloat/.test(body)) {
          this.raw(raw || `\\begin{${env}}${body}\\end{${env}}`, false)
          return
        }
        const figLabel = /\\label\{([^}]*)\}/.exec(body)?.[1]
        const blocks = this.subBlocks(body.replace(/^\s*\[[^\]]*\]/, ''), st, null)
        const cap = /\\caption\{/.exec(body)
        let caption = ''
        if (cap) {
          const start = cap.index + cap[0].length - 1
          caption = body.slice(start + 1, matchClose(body, start)).replace(/\\label\{[^}]*\}/g, '').trim()
        }
        const fig = blocks.find((b) => b.type === 'figure')
        if (fig && caption) fig.attrs = { ...fig.attrs, caption: captionText(caption) }
        if (fig && figLabel) fig.attrs = { ...fig.attrs, label: figLabel }
        // the placement specifier ('' when none: the class's default, tbp)
        if (fig && base === 'figure') fig.attrs = { ...fig.attrs, float: /^\s*\[([^\]]*)\]/.exec(body)?.[1].trim() ?? '' }
        this.flush()
        // drop the paragraph produced by \caption when it was attached to a figure
        this.blocks.push(...(fig ? blocks.filter((b) => b.type !== 'paragraph') : blocks))
        return
      }
      case 'tabular':
      case 'tabularx':
      case 'longtable':
      case 'array': {
        let b = body
        if (base === 'tabularx') b = b.replace(/^\s*\{[^}]*\}/, '')
        b = b.replace(/^\s*(\[[^\]]*\])?\s*\{/, '{')
        let specText = ''
        if (b.trimStart().startsWith('{')) {
          const start = b.indexOf('{')
          const close = matchClose(b, start)
          specText = b.slice(start + 1, close)
          b = b.slice(close + 1)
        }
        const spec = parseColSpec(specText)
        b = b.replace(/\\(endhead|endfirsthead|endfoot|endlastfoot)\b/g, '').replace(/\\noalign\{[^{}]*\}/g, '')
        const parts = splitTop(b, /\\\\(\[[^\]]*\])?/g)
        const rowsIn: { rules: string[]; clines: string[]; cells: string[] }[] = []
        let end: string[] = []
        parts.forEach((part, k) => {
          const lead = leadRules(part)
          if (!lead.rest.trim()) {
            if (k === parts.length - 1) end = lead.rules
            return
          }
          rowsIn.push({ rules: lead.rules, clines: lead.clines, cells: splitTop(lead.rest.trim(), /&/g) })
        })
        if (!rowsIn.length) return
        // a size declared before the tabular (\begin{center}\small, {\small\begin{tabular}…}) is the table's size, not each cell's
        const tsize = st.size ? SIZES.find((x) => `${x.em}em` === st.size)?.cmd : undefined
        const stCell: Style = tsize ? { ...st, size: undefined } : st
        const content = rowsIn.map((row, ri) => {
          let col = 0
          let pendingBl = false
          const cells = row.cells.map((cell) => {
            let txt = cell.trim()
            const mc = parseMulticolumn(txt)
            let colspan = 1
            let cs: ColSpec | undefined = spec[col]
            if (mc) {
              colspan = mc.span
              txt = mc.body
              cs = parseColSpec(mc.spec)[0] ?? cs
            }
            const first = col
            const bl0 = pendingBl
            pendingBl = false
            col += colspan
            const lastCol = col >= spec.length
            const inl = this.inlineTrim(txt, stCell)
            const allBold = ri === 0 && inl.length > 0 && inl.every((n) => n.marks?.some((m) => m.type === 'bold'))
            if (allBold) inl.forEach((n) => (n.marks = n.marks?.filter((m) => m.type !== 'bold')))
            // a rule between two columns is drawn once, as the left rule of the right one
            if (mc && cs?.br && !lastCol) pendingBl = true
            const bl = !!(cs?.bl || bl0 || (first > 0 && !mc && spec[first - 1]?.br))
            const attrs: Record<string, unknown> = { colspan, rowspan: 1, align: cs?.align && cs.align !== 'left' ? cs.align : null, bl, br: !!(lastCol && cs?.br) }
            if (cs?.pw) attrs.pw = cs.pw
            return {
              type: allBold ? 'tableHeader' : 'tableCell',
              attrs,
              content: [{ type: 'paragraph', content: inl.filter((n) => n.type !== 'text' || n.text) }],
            }
          })
          // \cline{a-b}: the cells it covers get a rule over them
          for (const cl of row.clines) {
            const [a, bb] = cl.split('-').map((x) => parseInt(x))
            let c0 = 1
            for (const cell of cells) {
              const span = (cell.attrs.colspan as number) ?? 1
              if (c0 >= a && c0 + span - 1 <= (bb || a)) cell.attrs.ct = true
              c0 += span
            }
          }
          const rules = row.rules.join(' ')
          return { type: 'tableRow', attrs: { rules }, content: cells }
        })
        const place = this.align === 'center' ? 'center' : this.align === 'left' || this.align === 'right' ? 'left' : 'inline'
        this.pushBlock({ type: 'table', attrs: { place, end: end.join(' '), ...(tsize ? { size: tsize } : {}), ...(tabStretch !== 1 ? { stretch: tabStretch } : {}), ...(tabExtra ? { extra: tabExtra } : {}) }, content })
        return
      }
      default: {
        this.flush()
        if (TRANSPARENT_ENVS.has(env) || TRANSPARENT_ENVS.has(base)) {
          // \begin{Large}…\end{Large} is the size declaration over its body
          const size = SIZES.find((x) => x.cmd === env)
          const inner = size ? { ...st, size: size.cmd === 'normalsize' ? undefined : `${size.em}em` } : st
          this.blocks.push(...this.subBlocks(body.replace(/^\s*(\[[^\]]*\])?(\{[^{}]*\})?/, ''), inner))
          return
        }
        // any other environment (theorems, proofs, boxes from packages…) stays an editable block
        const args = /^(?:\[[^\]]*\]|\{[^{}]*\})*/.exec(body)![0]
        const blocks = this.subBlocks(body.slice(args.length), st, null)
        const block = { type: 'envBlock', attrs: { env, args }, content: blocks.length ? blocks : [{ type: 'paragraph' }] }
        this.blocks.push(block)
        if (env === 'abstract' && this.meta.ams && !this.meta.titled) this.meta.abstract = block
      }
    }
  }
}

type Resolver = (name: string) => string | null

let resolveImage: Resolver = () => null
/** text-mode macros from the preamble (\newcommand…): kept verbatim when used */
/** \\arraystretch and \\extrarowheight as last set (they apply to the tabulars that follow) */
let tabStretch = 1
let tabExtra: string | null = null
function noteTabularSettings(src: string) {
  for (const m of src.matchAll(/\\renewcommand\s*\{?\\arraystretch\}?\s*\{([\d.]+)\}|\\setlength\s*\{?\\extrarowheight\}?\s*\{([^}]*)\}/g)) {
    if (m[1]) tabStretch = parseFloat(m[1]) || 1
    else tabExtra = m[2].trim() === '0pt' ? null : m[2].trim()
  }
}
let macroNames = new Set<string>()
let theoremCmds = new Set<string>()
let amsthm = false
/** amsart and amsproc print no date unless \\date gives one (the standard classes default to \\today) */
let amsDate = false
let macroArity = new Map<string, number>()
let resolveInput: (name: string) => string = (n) => (/\.[a-z]+$/i.test(n) ? n : `${n}.tex`)

/** `\\newcommand`-style definitions, turned into MathLive macros. */
export function parseMacros(preamble: string): Record<string, string | { def: string; args: number }> {
  const out: Record<string, string | { def: string; args: number }> = {}
  const src = stripComments(preamble)
  const re = /\\(?:re)?newcommand\*?\s*\{?\\([a-zA-Z]+)\}?\s*(?:\[(\d)\])?\s*(?:\[[^\]]*\])?\s*\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1
    const end = matchClose(src, start)
    const def = src.slice(start + 1, end)
    out[m[1]] = m[2] ? { def, args: Number(m[2]) } : def
  }
  const ops = /\\DeclareMathOperator\*?\s*\{?\\([a-zA-Z]+)\}?\s*\{([^}]*)\}/g
  while ((m = ops.exec(src))) out[m[1]] = `\\operatorname{${m[2]}}`
  const defs = /\\def\s*\\([a-zA-Z]+)\s*\{/g
  while ((m = defs.exec(src))) {
    const start = m.index + m[0].length - 1
    out[m[1]] = src.slice(start + 1, matchClose(src, start))
  }
  return out
}

export function graphicsPaths(preamble: string): string[] {
  const m = /\\graphicspath\s*\{((?:\s*\{[^}]*\})*)\s*\}/.exec(preamble)
  if (!m) return []
  return [...m[1].matchAll(/\{([^}]*)\}/g)].map((x) => x[1])
}

export interface ImportResult {
  doc: JSONContent
  settings: Partial<DocSettings>
  title?: string
  /** the original preamble, when the source is not a Visual LaTeX export */
  preamble?: string
  /** whatever followed \end{document}, kept verbatim */
  trailer?: string
}

export interface ImportOptions {
  /** maps an \\includegraphics argument to a project file path */
  resolveImage?: Resolver
  /** maps an \\input argument to a project file path */
  resolveInput?: (name: string) => string
  /** preamble of the main file, for sub-files (its macros are kept as written) */
  mainPreamble?: string
}

export function fromLatex(source: string, opts: ImportOptions = {}): ImportResult {
  resolveImage = opts.resolveImage ?? (() => null)
  resolveInput = opts.resolveInput ?? ((n) => (/\.[a-z]+$/i.test(n) ? n : `${n}.tex`))
  const src = stripComments(source.replace(/\r\n?/g, '\n'))
  const settings: Partial<DocSettings> = {}
  const cls = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/.exec(src)
  if (cls) {
    const opts = cls[1] ?? ''
    const size = /(10|11|12)pt/.exec(opts)
    // the classes default to 10pt when no size is given
    settings.fontSize = (size ? Number(size[1]) : 10) as 10 | 11 | 12
    if (/a4paper/.test(opts)) settings.paper = 'a4'
    else if (/letterpaper/.test(opts)) settings.paper = 'letter'
    settings.docClass = cls[2] === 'report' || cls[2] === 'book' ? 'report' : 'article'
  }
  if (/\\setcounter\{secnumdepth\}\{0\}/.test(src)) settings.numberSections = false

  const begin = src.indexOf('\\begin{document}')
  // LaTeX stops reading at the first \\end{document}; anything after it is ignored
  const end = begin >= 0 ? src.indexOf('\\end{document}', begin) : -1
  const head = begin >= 0 ? src.slice(0, begin) : ''
  const body = begin >= 0 ? src.slice(begin + '\\begin{document}'.length, end >= 0 ? end : undefined) : src

  macroNames = new Set()
  tabStretch = 1
  tabExtra = null
  noteTabularSettings(`${opts.mainPreamble ?? ''}\n${head}`)
  macroArity = new Map()
  theoremCmds = new Set(Object.keys(parseTheorems(`${opts.mainPreamble ?? ''}\n${head}`)))
  amsDate = /\\documentclass\s*(\[[^\]]*\])?\s*\{ams(art|proc)\}/.test(`${opts.mainPreamble ?? ''}\n${head}`)
  amsthm = /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\bamsthm\b|\\documentclass\s*(\[[^\]]*\])?\s*\{ams(art|proc|book)\}/.test(`${opts.mainPreamble ?? ''}\n${head}`)
  for (const pre of [opts.mainPreamble ?? '', head]) {
    for (const m of stripComments(pre).matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([a-zA-Z]+)\}?\s*(?:\[(\d)\])?/g)) {
      macroNames.add(m[1])
      macroArity.set(m[1], Number(m[2] ?? 0))
    }
    for (const m of stripComments(pre).matchAll(/\\(?:New|Renew|Provide)DocumentCommand\s*\{?\\([a-zA-Z]+)\}?\s*\{([^}]*)\}/g)) {
      macroNames.add(m[1])
      macroArity.set(m[1], (m[2].match(/[mo]/g) ?? []).length)
    }
  }

  const meta: Parser['meta'] = { ams: /^ams(art|proc|book)$/.test(cls?.[2]?.trim() ?? '') }
  const grab = (cmd: 'title' | 'author' | 'date') => {
    const m = new RegExp(`\\\\${cmd}\\s*\\{`).exec(head)
    if (m) {
      const start = m.index + m[0].length - 1
      meta[cmd] = head.slice(start + 1, matchClose(head, start))
    }
  }
  grab('title')
  grab('author')
  grab('date')

  const p = new Parser(meta)
  p.parse(body, {}, false)
  p.flush()
  const content = p.blocks.length ? p.blocks : [{ type: 'paragraph' }]
  const firstLine = /^%\s*(.+?)\s+—\s+created with Visual LaTeX/m.exec(source)?.[1]
  const title = firstLine ?? meta.title?.replace(/\\[a-zA-Z]+|[{}]/g, '').trim()
  const rawBegin = source.indexOf('\\begin{document}')
  const preamble = rawBegin >= 0 && !firstLine && /\\documentclass/.test(source) ? source.slice(0, rawBegin).replace(/\s+$/, '') + '\n' : undefined
  // text after \end{document} is ignored by LaTeX but kept, so exporting does not lose it
  const rawEnd = rawBegin >= 0 ? source.indexOf('\\end{document}', rawBegin) : -1
  const after = rawEnd >= 0 ? source.slice(rawEnd + '\\end{document}'.length) : ''
  const trailer = after.trim() ? after.replace(/\s+$/, '') + '\n' : undefined
  return { doc: { type: 'doc', content }, settings, title, preamble, trailer }
}
