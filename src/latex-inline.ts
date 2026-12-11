import type { JSONContent } from '@tiptap/core'
import { colorToLatex } from './texcolor'

/**
 * Inline content (text runs, formulas, references… with their marks) as LaTeX.
 *
 * Marks are ranges, not per-node decorations: a mark shared by consecutive nodes is opened once and stays open
 * across them, and of the marks starting at the same node the one that runs longest is opened first (outermost),
 * so overlapping bold, italic, colour and size nest as a person would write them:
 *
 *     {\Large \textcolor{red}{Before \textbf{bold} after}}     not     {\Large \textcolor{red}{Before }}\textbf{{\Large …
 *
 * Every mark's LaTeX comes from {@link MARK_LATEX}, the one table of how marks map to LaTeX (the importer reads the
 * same commands back). Size is a declaration (`\Large`): it needs a group of its own, except when it covers the
 * whole of something that is a group already (a table cell, a heading's argument). A size covering a whole paragraph
 * ends the paragraph inside its group (`{\Large …\par}`), so the lines get that size's \baselineskip, as the editor
 * shows them.
 */

/** one LaTeX-level mark: textStyle carries two (size and colour), which nest independently */
interface TexMark {
  /** identity: equal keys continue the same range */
  key: string
  /** nesting preference among marks opened together over the same range (low: outside) */
  rank: number
  /** a declaration (\large) rather than a command taking the text as its argument (\textbf{…}) */
  decl?: boolean
  open: string
  close: string
}

type Mark = NonNullable<JSONContent['marks']>[number]

/** The size commands and the relative size (em) the editor shows them at. */
export const SIZES: { cmd: string; label: string; em: number }[] = [
  { cmd: 'tiny', label: 'Tiny', em: 0.5 },
  { cmd: 'scriptsize', label: 'Script', em: 0.7 },
  { cmd: 'footnotesize', label: 'Footnote', em: 0.8 },
  { cmd: 'small', label: 'Small', em: 0.9 },
  { cmd: 'normalsize', label: 'Normal', em: 1 },
  { cmd: 'large', label: 'large', em: 1.2 },
  { cmd: 'Large', label: 'Large', em: 1.44 },
  { cmd: 'LARGE', label: 'LARGE', em: 1.728 },
  { cmd: 'huge', label: 'huge', em: 2.074 },
  { cmd: 'Huge', label: 'Huge', em: 2.488 },
]

export function sizeCmdFromCss(css: string | null | undefined): string | null {
  if (!css) return null
  const v = parseFloat(css)
  if (!isFinite(v)) return null
  let best = SIZES[4]
  for (const s of SIZES) if (Math.abs(s.em - v) < Math.abs(best.em - v)) best = s
  return best.cmd === 'normalsize' ? null : best.cmd
}

const cmd = (key: string, rank: number, open: string): TexMark => ({ key, rank, open, close: '}' })

/** How each mark is written in LaTeX. Marks not listed (descLabel, authorCol) are structure the blocks write. */
export const MARK_LATEX: Record<string, (m: Mark) => TexMark[]> = {
  textStyle: (m) => {
    const out: TexMark[] = []
    const size = sizeCmdFromCss(m.attrs?.fontSize)
    if (size) out.push({ key: `size:${size}`, rank: 0, decl: true, open: `\\${size}`, close: '' })
    const color = colorToLatex(m.attrs?.color)
    if (color) out.push(cmd(`color:${color}`, 1, `\\textcolor${color}{`))
    return out
  },
  link: (m) => {
    const href = String(m.attrs?.href ?? '')
    return [cmd(`link:${href}`, 2, `\\href{${href.replace(/([%#\\])/g, '\\$1')}}{`)]
  },
  textCase: (m) => {
    const c = String(m.attrs?.case ?? 'upper')
    return [cmd(`case:${c}`, 3, c === 'sc' ? '\\textsc{' : c === 'lower' ? '\\MakeLowercase{' : '\\MakeUppercase{')]
  },
  bold: () => [cmd('bold', 4, '\\textbf{')],
  italic: () => [cmd('italic', 5, '\\textit{')],
  underline: () => [cmd('underline', 6, '\\uline{')],
  strike: () => [cmd('strike', 7, '\\sout{')],
  code: () => [cmd('code', 8, '\\texttt{')],
}

function texMarks(marks: JSONContent['marks']): TexMark[] {
  const out: TexMark[] = []
  for (const m of marks ?? []) for (const t of MARK_LATEX[m.type]?.(m) ?? []) if (!out.some((x) => x.key === t.key)) out.push(t)
  return out
}

export interface InlineOptions {
  /** LaTeX of a text run (escaped) */
  text: (s: string) => string
  /** LaTeX of any other inline node (formula, footnote, reference…) */
  atom: (n: JSONContent, i: number, nodes: JSONContent[]) => string
  /**
   * What the content is: 'group' when it is already a TeX group (a table cell, a command's argument), so a
   * declaration covering all of it needs no braces; 'paragraph' when it is a whole paragraph, so a size covering all of
   * it takes the paragraph's end into its group.
   */
  scope?: 'group' | 'paragraph' | 'inline'
  /** marks every node has on top of its own (a header cell's bold) */
  extra?: Mark[]
}

/** a hard line break keeps the declarations open around it; commands close before it */
const isBreak = (n: JSONContent) => n.type === 'hardBreak'

export function inlineLatex(nodes: JSONContent[] | undefined, o: InlineOptions): string {
  if (!nodes?.length) return ''
  const scope = o.scope ?? 'inline'
  const own = nodes.map((n) => texMarks([...(o.extra ?? []), ...(n.marks ?? [])]))
  // a line break carries the declarations around it (whatever marks the editor gave it), never commands
  const marks = own.map((ms, i) => {
    if (!isBreak(nodes[i])) return ms
    const prev = own[i - 1] ?? []
    const next = own[i + 1] ?? []
    return prev.filter((m) => m.decl && next.some((x) => x.key === m.key))
  })
  const has = (i: number, key: string) => marks[i]?.some((m) => m.key === key) ?? false
  const runLength = (i: number, key: string) => {
    let j = i
    while (j < nodes.length && has(j, key)) j++
    return j - i
  }

  const stack: { mark: TexMark; close: string }[] = []
  let out = ''
  const emit = (s: string) => {
    if (!s) return
    // a control word directly followed by a letter needs a separator
    if (/\\[a-zA-Z]+$/.test(out) && /^[a-zA-Z]/.test(s)) out += ' '
    out += s
  }
  const closeTo = (depth: number) => {
    while (stack.length > depth) out += stack.pop()!.close
  }

  nodes.forEach((n, i) => {
    const want = marks[i]
    // keep the longest run of open marks this node still has (inner marks close first)
    let keep = 0
    while (keep < stack.length && want.some((m) => m.key === stack[keep].mark.key)) keep++
    closeTo(keep)
    const opening = want
      .filter((m) => !stack.some((s) => s.mark.key === m.key))
      .map((m) => ({ m, len: runLength(i, m.key) }))
      .sort((a, b) => b.len - a.len || a.m.rank - b.m.rank)
    for (const { m, len } of opening) {
      const whole = i === 0 && len === nodes.length && stack.every((s) => s.mark.decl)
      if (!m.decl) {
        emit(m.open)
        stack.push({ mark: m, close: m.close })
      } else if (whole && scope === 'group') {
        // the group is there already: \Large at its start
        emit(`${m.open} `)
        stack.push({ mark: m, close: '' })
      } else if (whole && scope === 'paragraph' && stack.length === 0) {
        emit(`{${m.open} `)
        stack.push({ mark: m, close: '\\par}' })
      } else {
        emit(`{${m.open} `)
        stack.push({ mark: m, close: '}' })
      }
    }
    const body = n.type === 'text' ? o.text(n.text ?? '') : o.atom(n, i, nodes)
    // spaces after a declaration's control word are skipped by TeX: keep a leading space with {}
    if (/\\[a-zA-Z]+ $/.test(out) && /^\s/.test(body) && stack.length && stack[stack.length - 1].mark.decl) out = `${out.slice(0, -1)}{}`
    emit(body)
  })
  closeTo(0)
  return out
}
