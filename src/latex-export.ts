import { vspaceLatex } from './vspace'
import type { JSONContent } from '@tiptap/core'
import { normalizeMath } from './aliases'
import { inlineLatex, type InlineOptions } from './latex-inline'
import { mathColorsToLatex } from './texcolor'
import { parseRules, ruleLatex } from './tabrules'

export interface DocSettings {
  paper: 'letter' | 'a4'
  fontSize: 10 | 11 | 12
  numberSections: boolean
  docClass: 'article' | 'report'
  /** words the spell checker accepts in this document */
  dictionary?: string[]
}

export const DEFAULT_SETTINGS: DocSettings = { paper: 'letter', fontSize: 11, numberSections: true, docClass: 'article' }

export { SIZES, sizeCmdFromCss } from './latex-inline'

const TEXT_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  '\u00a0': '~',
  '“': '``',
  '”': "''",
  '‘': '`',
  '’': "'",
  '—': '---',
  '–': '--',
  '…': '\\ldots{}',
}

export function escapeText(s: string): string {
  return s.replace(/[\\{}$&#%_^~\u00a0“”‘’—–…]/g, (c) => TEXT_ESCAPES[c])
}

/**
 * Captions are edited as plain text that is their LaTeX source with the escapes of % & # _ taken off (what a person
 * reads), so formulas, \cite, \emph… in a caption stay as written. These two functions are the two directions.
 */
export function captionText(latex: string): string {
  return latex.replace(/\\([&%#_])/g, '$1')
}

export function captionLatex(text: string): string {
  // formulas ($…$) as written; elsewhere the specials a person types as characters are escaped
  return text
    .split(/(\$[^$]*\$)/)
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\\])(?=[&%#_])/g, '$1\\').replace(/(^|[^\\])\^/g, '$1\\textasciicircum{}')))
    .join('')
}

/**
 * A formula as LaTeX: the editor keeps formulas in MathLive's dialect (they are edited there); this turns what only
 * MathLive understands into standard LaTeX. Everything else is left as written.
 */
export function cleanMath(latex: string): string {
  return mathColorsToLatex(normalizeMath(latex).replace(/\\bgcolor\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '\\colorbox{$1}{$$$2$$}'))
    // an empty slot: nothing (an empty optional argument goes with its brackets: \sqrt[]{x} is \sqrt{x})
    .replace(/\[\\placeholder(\[[^\]]*\])?\{[^}]*\}\]/g, '')
    .replace(/\{\\placeholder(\[[^\]]*\])?\{[^}]*\}\}/g, '{}')
    .replace(/\\placeholder(\[[^\]]*\])?\{[^}]*\}/g, '{}')
    .replace(/\\differentialD(?![a-zA-Z])/g, '\\mathrm{d}')
    .replace(/\\capitalDifferentialD(?![a-zA-Z])/g, '\\mathrm{D}')
    .replace(/\\exponentialE(?![a-zA-Z])/g, '\\mathrm{e}')
    .replace(/\\imaginaryI(?![a-zA-Z])/g, '\\mathrm{i}')
    .replace(/\\imaginaryJ(?![a-zA-Z])/g, '\\mathrm{j}')
    .trim()
}

interface Ctx {
  images: { name: string; src: string }[]
  /** \\title, \\author and \\date the preamble sets: written there (see {@link toLatexDocument}), not in the body */
  preambleFront: Set<string>
  front: Record<string, string>
  /** folder of the main file: paths in \\includegraphics and \\input are relative to it */
  baseDir: string
}

/** `path` as seen from `dir` (LaTeX resolves paths from the main file's folder). */
export function relPath(path: string, dir: string): string {
  if (!dir) return path
  if (path.startsWith(dir + '/')) return path.slice(dir.length + 1)
  const a = dir.split('/')
  const b = path.split('/')
  let i = 0
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/')
}

function uniqueImageName(ctx: Ctx, src: string, name: string): string {
  const existing = ctx.images.find((i) => i.src === src)
  if (existing) return existing.name
  const mime = /^data:image\/([a-zA-Z0-9+]+)/.exec(src)?.[1] ?? 'png'
  const ext = mime === 'jpeg' ? 'jpg' : mime === 'svg+xml' ? 'svg' : mime
  let base = (name || 'image').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'image'
  let candidate = `images/${base}.${ext}`
  let i = 2
  while (ctx.images.some((im) => im.name === candidate)) candidate = `images/${base}-${i++}.${ext}`
  ctx.images.push({ name: candidate, src })
  return candidate
}

/** LaTeX of an inline node other than text */
function atomLatex(n: JSONContent, i: number, nodes: JSONContent[], ctx: Ctx): string {
  switch (n.type) {
    case 'mathInline':
      return `$${cleanMath(n.attrs?.latex ?? '')}$`
    case 'hardBreak':
      return i === 0 ? '\\mbox{}\\\\\n' : '\\\\\n'
    case 'footnote':
      return `\\${n.attrs?.thanks ? 'thanks' : 'footnote'}{${String(n.attrs?.latex ?? '')}}`
    case 'rawInline': {
      const l = String(n.attrs?.latex ?? '')
      if (l === '\\and') return ' \\and '
      // a theorem head like \sol[note] glued to following letters gets a space
      const next = nodes[i + 1]
      return l + (/\\[a-zA-Z]+\[[^\]]*\]$/.test(l) && next?.type === 'text' && /^[a-zA-Z]/.test(next.text ?? '') ? ' ' : '')
    }
    default:
      return inline(n.content, ctx)
  }
}

/** Inline content as LaTeX; `scope` says whether it is a whole paragraph or a TeX group of its own (inline-latex.ts). */
function inline(nodes: JSONContent[] | undefined, ctx: Ctx, scope: InlineOptions['scope'] = 'inline', extra?: InlineOptions['extra']): string {
  return inlineLatex(nodes, { text: escapeText, atom: (n, i, all) => atomLatex(n, i, all, ctx), scope, extra })
}

function alignEnv(align: string | null | undefined, kind: 'paragraph' | 'heading' | 'title'): string | null {
  const a = align ?? null
  if (kind === 'title') return a === 'left' ? 'flushleft' : a === 'right' ? 'flushright' : 'center'
  if (a === 'center') return 'center'
  if (a === 'right') return 'flushright'
  if (a === 'left' && kind === 'paragraph') return 'flushleft'
  return null
}

function blockEnvKind(n: JSONContent): string | null {
  if (n.type === 'paragraph') return alignEnv(n.attrs?.textAlign, 'paragraph')
  if (n.type === 'heading') return alignEnv(n.attrs?.textAlign, 'heading')
  if (n.type === 'title') return alignEnv(n.attrs?.textAlign, 'title')
  return null
}

const HEADINGS = ['section', 'subsection', 'subsubsection']

function blockBody(n: JSONContent, ctx: Ctx, settings: DocSettings): string {
  switch (n.type) {
    case 'paragraph': {
      const body = inline(n.content, ctx, 'paragraph')
      return body.trim() === '' ? '\\vspace{\\baselineskip}' : body
    }
    case 'title':
      return `{\\LARGE\\bfseries ${inline(n.content, ctx)}\\par}`
    case 'heading': {
      const level = Math.min(3, Math.max(1, n.attrs?.level ?? 1))
      const star = settings.numberSections && !n.attrs?.star ? '' : '*'
      const cmd = n.attrs?.cmd || HEADINGS[level - 1]
      return `\\${cmd}${star}{${inline(n.content, ctx, 'group')}}${n.attrs?.label ? `\\label{${n.attrs.label}}` : ''}`
    }
    default:
      return block(n, ctx, settings)
  }
}

function indent(s: string, pad = '  '): string {
  return s
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n')
}

function block(n: JSONContent, ctx: Ctx, settings: DocSettings): string {
  switch (n.type) {
    case 'paragraph':
    case 'heading':
    case 'title':
      return blockBody(n, ctx, settings)
    case 'mathDisplay': {
      const tex = cleanMath(n.attrs?.latex ?? '')
      const label = n.attrs?.label ? `\\label{${n.attrs.label}}` : ''
      const env = n.attrs?.env as string | null | undefined
      if (env) {
        // align, gather, multline...: written back as the environment, without the aligned/gathered the editor draws it with
        const inner = tex.replace(/^\s*\\begin\{(aligned|gathered)\}([\s\S]*)\\end\{\1\}\s*$/, '$2').trim()
        const name = `${env}${n.attrs?.numbered ? '' : '*'}`
        return `\\begin{${name}}${label}\n  ${inner}\n\\end{${name}}`
      }
      if (n.attrs?.numbered) return `\\begin{equation}${label}\n  ${tex}\n\\end{equation}`
      if (label) return `\\begin{equation*}${label}\n  ${tex}\n\\end{equation*}`
      return `\\[\n  ${tex}\n\\]`
    }
    case 'bulletList':
    case 'orderedList': {
      const desc = n.type === 'bulletList' && !!n.attrs?.desc
      const env = n.type === 'orderedList' ? 'enumerate' : desc ? 'description' : 'itemize'
      const items = (n.content ?? []).map((li) => {
        const kids = [...(li.content ?? [])]
        let head = li.attrs?.lbl !== undefined && li.attrs?.lbl !== null && !desc ? `\\item[${li.attrs.lbl}] ` : '\\item '
        // a description's label (the descLabel run at the start of the item) is \item's optional argument
        const first = kids[0]
        if (desc && first?.type === 'paragraph') {
          const nodes = first.content ?? []
          let k = 0
          while (k < nodes.length && nodes[k].marks?.some((m) => m.type === 'descLabel')) k++
          if (k) {
            const label = inline(nodes.slice(0, k).map((x) => ({ ...x, marks: x.marks?.filter((m) => m.type !== 'descLabel') })), ctx, 'group')
            head = `\\item[${label}] `
            kids[0] = { ...first, content: nodes.slice(k) }
          }
        }
        const parts = kids.map((c) => block(c, ctx, settings))
        return head + parts.join('\n\n')
      })
      return `\\begin{${env}}\n${indent(items.join('\n'))}\n\\end{${env}}`
    }
    case 'blockquote': {
      const env = n.attrs?.kind === 'quotation' || n.attrs?.kind === 'verse' ? String(n.attrs.kind) : 'quote'
      return `\\begin{${env}}\n${indent(blocks(n.content, ctx, settings))}\n\\end{${env}}`
    }
    case 'codeBlock': {
      const text = (n.content ?? []).map((t) => t.text ?? '').join('')
      return `\\begin{verbatim}\n${text}\n\\end{verbatim}`
    }
    case 'horizontalRule':
      return '\\noindent\\rule{\\linewidth}{0.4pt}'
    case 'pageBreak':
      return '\\newpage'
    case 'vspace':
      return vspaceLatex(n.attrs as { cmd: string; amount: string })
    case 'figure': {
      let file = (n.attrs?.file as string | undefined) || ''
      if (!file && n.attrs?.src) file = uniqueImageName(ctx, n.attrs.src, n.attrs?.name ?? 'image')
      if (!file) file = 'missing-image'
      else if (n.attrs?.file) file = relPath(file, ctx.baseDir)
      const width = Number(n.attrs?.width ?? 0.6).toFixed(2)
      const align = n.attrs?.align ?? 'center'
      const placement = align === 'left' ? '\\raggedright' : align === 'right' ? '\\raggedleft' : '\\centering'
      const opts = n.attrs?.opts as string | null | undefined
      const graphic = opts !== null && opts !== undefined ? `\\includegraphics${opts ? `[${opts}]` : ''}{${file}}` : `\\includegraphics[width=${width}\\linewidth]{${file}}`
      const caption = (n.attrs?.caption ?? '').trim()
      const label = n.attrs?.label ? `\n  \\label{${n.attrs.label}}` : ''
      const fps = n.attrs?.float as string | null | undefined
      if (fps !== null && fps !== undefined) {
        // a float: its placement specifier as it was written (none: the class's default)
        return `\\begin{figure}${fps ? `[${fps}]` : ''}\n  ${placement}\n  ${graphic}${caption ? `\n  \\caption{${captionLatex(caption)}}` : ''}${label}\n\\end{figure}`
      }
      if (caption || label) {
        return `\\begin{figure}[H]\n  ${placement}\n  ${graphic}${caption ? `\n  \\caption{${captionLatex(caption)}}` : ''}${label}\n\\end{figure}`
      }
      return `{${placement}\n${graphic}\\par}`
    }
    case 'include': {
      const cmd = n.attrs?.cmd || 'input'
      let file = relPath(String(n.attrs?.file ?? ''), ctx.baseDir)
      if (cmd !== 'subfile') file = file.replace(/\.tex$/, '')
      return `\\${cmd}{${file}}`
    }
    case 'rawBlock':
      return String(n.attrs?.latex ?? '')
    case 'envBlock': {
      const env = n.attrs?.env || 'theorem'
      return `\\begin{${env}}${n.attrs?.args ?? ''}\n${blocks(n.content, ctx, settings)}\n\\end{${env}}`
    }
    case 'table': {
      const rows = n.content ?? []
      const spanOf = (c: JSONContent) => c.attrs?.colspan ?? 1
      const cols = Math.max(1, ...rows.map((r) => (r.content ?? []).reduce((a, c) => a + spanOf(c), 0)))
      const letter = (c: JSONContent) => {
        const w = c.attrs?.pw
        if (w) return `p{${w}}`
        const al = c.attrs?.align
        return al === 'center' ? 'c' : al === 'right' ? 'r' : 'l'
      }
      // the column spec comes from a row without merged cells (the widest otherwise)
      const plain = rows.find((r) => (r.content ?? []).length === cols && (r.content ?? []).every((c) => spanOf(c) === 1))
      const specRow = plain ?? rows[0]
      const specCells = specRow?.content ?? []
      const cellSpec = (c: JSONContent, last: boolean) => `${c.attrs?.bl === false ? '' : '|'}${letter(c)}${last && c.attrs?.br !== false ? '|' : ''}`
      const colSpecs = specCells.map((c, i) => cellSpec(c, i === specCells.length - 1))
      const spec = colSpecs.join('') || 'l'
      const lines = rows.map((r) => {
        const rc = r.content ?? []
        let col = 1
        const clines: string[] = []
        const cells = rc.map((c, ci) => {
          // a cell is a group: a size covering all of it is a bare \\Large; a header cell's text is bold
          const bold = c.type === 'tableHeader' ? [{ type: 'bold' }] : undefined
          const body = (c.content ?? []).map((p) => (p.type === 'paragraph' ? inline(p.content, ctx, 'group', bold) : block(p, ctx, settings))).join(c.attrs?.pw ? '\\par ' : ' ')
          const span = spanOf(c)
          if (c.attrs?.ct) clines.push(`\\cline{${col}-${col + span - 1}}`)
          const mine = cellSpec(c, ci === rc.length - 1)
          const colSpec = colSpecs[plain ? col - 1 : ci]
          col += span
          return span === 1 && mine === colSpec ? body : `\\multicolumn{${span}}{${mine}}{${body}}`
        })
        // the rules in the order written; \\cline comes from the cells it is over
        const toks = parseRules(r.attrs?.rules ?? 'h')
        if (clines.length && !toks.some((t) => t.k === 'c')) toks.push({ k: 'c' })
        const rules = toks.flatMap((t) => (t.k === 'c' ? clines : [ruleLatex(t)]))
        return rules.map((x) => `${x}\n`).join('') + `${cells.join(' & ')} \\\\`
      })
      const end = parseRules(n.attrs?.end ?? 'h')
        .map(ruleLatex)
        .filter(Boolean)
        .join('\n')
      const tab = `\\begin{tabular}{${spec}}\n${lines.join('\n')}${end ? `\n${end}` : ''}\n\\end{tabular}`
      const place = n.attrs?.place ?? 'center'
      // the table's size: a declaration in the environment around the tabular, or a group of its own
      const size = n.attrs?.size && n.attrs.size !== 'normalsize' ? `\\${n.attrs.size}` : ''
      if (n.attrs?.float) {
        const cap = n.attrs?.caption != null ? `\\caption{${captionLatex(String(n.attrs.caption))}}` : ''
        const lab = n.attrs?.label ? `\n\\label{${n.attrs.label}}` : ''
        const above = n.attrs?.cappos === 'above'
        const fps = n.attrs?.fps === null || n.attrs?.fps === undefined ? '[h]' : n.attrs.fps ? `[${n.attrs.fps}]` : ''
        return `\\begin{table}${fps}\n${place === 'center' ? '\\centering\n' : ''}${size ? `${size}\n` : ''}${above && cap ? `${cap}\n` : ''}${tab}${!above && cap ? `\n${cap}` : ''}${lab}\n\\end{table}`
      }
      if (place === 'center') return `\\begin{center}\n${size ? `${size}\n` : ''}${tab}\n\\end{center}`
      const body = size ? `{${size}\n${tab}}` : tab
      return place === 'left' ? `\\noindent${body}` : body
    }
    default:
      return blocks(n.content, ctx, settings)
  }
}

/**
 * Whether `n` is written in the paragraph `prev` ends (no blank line between them), as the editor lays it out: a
 * display is part of the paragraph it follows, the text after a display or list continues it when it was written so
 * (`cont`), and a list or quotation begun inside a paragraph (`hm`) starts without ending it.
 */
function continuesParagraph(prev: JSONContent, n: JSONContent): boolean {
  if (n.type === 'paragraph') return !!n.attrs?.cont
  if (n.type === 'mathDisplay') return prev.type === 'paragraph' && !blockEnvKind(prev) && !!prev.content?.length
  if (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'blockquote') return !!n.attrs?.hm && prev.type === 'paragraph'
  return false
}

function blocks(nodes: JSONContent[] | undefined, ctx: Ctx, settings: DocSettings): string {
  if (!nodes) return ''
  const out: string[] = []
  let i = 0
  while (i < nodes.length) {
    if (nodes[i].type === 'title' && nodes[i].attrs?.maketitle) {
      // \title, \author, \date and \maketitle, as the document had them (those the preamble sets go back there)
      const t = nodes[i++]
      const front: [string, string][] = [['title', inline(t.content, ctx, 'group')]]
      while (i < nodes.length && nodes[i].type === 'paragraph' && (nodes[i].attrs?.role === 'author' || nodes[i].attrs?.role === 'date')) {
        const p = nodes[i++]
        // the class's own \\today, shown but never written
        if (p.attrs!.role === 'date' && t.attrs?.autodate && p.content?.length === 1 && p.content[0].attrs?.latex === '\\today') continue
        front.push([p.attrs!.role, inline(p.content, ctx, 'group').replace(/\s*\u2003\u2003\s*/g, ' \\and ')])
      }
      if (t.attrs?.nodate && !front.some(([k]) => k === 'date')) front.push(['date', ''])
      const lines: string[] = []
      for (const [k, v] of front) {
        if (ctx.preambleFront.has(k)) ctx.front[k] = v
        else lines.push(`\\${k}{${v}}`)
      }
      // amsart's abstract goes back before \maketitle, where it was written
      if (nodes[i]?.type === 'envBlock' && nodes[i].attrs?.env === 'abstract' && nodes[i].attrs?.beforeTitle) lines.push(block(nodes[i++], ctx, settings))
      lines.push('\\maketitle')
      out.push(lines.join('\n'))
      continue
    }
    const env = blockEnvKind(nodes[i])
    if (env) {
      // group consecutive blocks that share an alignment environment
      const group: string[] = []
      while (i < nodes.length && blockEnvKind(nodes[i]) === env) {
        group.push(blockBody(nodes[i], ctx, settings))
        i++
      }
      out.push(`\\begin{${env}}\n${indent(group.join('\n\n'))}\n\\end{${env}}`)
    } else {
      // what continues the paragraph before it is written without a blank line
      if (out.length && i > 0 && continuesParagraph(nodes[i - 1], nodes[i])) out[out.length - 1] += `\n${block(nodes[i], ctx, settings)}`
      else out.push(block(nodes[i], ctx, settings))
      i++
    }
  }
  return out.join('\n\n')
}

export interface LatexExport {
  tex: string
  images: { name: string; src: string }[]
  /** \title, \author, \date for the preamble (the ones it sets already), when a preamble was given */
  front?: Record<string, string>
}

/**
 * Body of a document (what goes between \\begin{document} and \\end{document}). With the document's `preamble`,
 * title, author and date it sets are returned in `front` instead of being repeated in the body.
 */
export function toLatexBody(doc: JSONContent, settings: DocSettings, baseDir = '', preamble?: string): LatexExport {
  const ctx: Ctx = { images: [], baseDir, preambleFront: new Set(preamble ? frontCommands(preamble) : []), front: {} }
  // trim trailing empty paragraphs (the editor always keeps one)
  const content = [...(doc.content ?? [])]
  while (content.length && content[content.length - 1].type === 'paragraph' && !content[content.length - 1].content?.length) content.pop()
  return { tex: blocks(content, ctx, settings), images: ctx.images, front: ctx.front }
}

export const VLX_MARK = 'created with Visual LaTeX'

/* -------------------------------------------------------------- preamble */

/** a preamble without its comments (what LaTeX reads) */
function uncomment(src: string): string {
  return src.replace(/(^|[^\\])%.*$/gm, '$1')
}

/** index of the brace closing the one at `start` */
function closeBrace(s: string, start: number): number {
  let depth = 0
  for (let i = start; i < s.length; i++) {
    if (s[i] === '\\') i++
    else if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return i
  }
  return -1
}

/** where `\cmd[…]{arg}` is in `src` (outside comments): the argument's braces */
function findCommandArg(src: string, cmd: string): { open: number; close: number } | null {
  const re = new RegExp(`\\\\${cmd}(?![a-zA-Z])\\s*(\\[[^\\]]*\\])?\\s*\\{`, 'g')
  for (let m: RegExpExecArray | null; (m = re.exec(src)); ) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1
    if (/(^|[^\\])%/.test(src.slice(lineStart, m.index))) continue
    const open = m.index + m[0].length - 1
    const close = closeBrace(src, open)
    if (close > 0) return { open, close }
  }
  return null
}

function frontCommands(preamble: string): string[] {
  return ['title', 'author', 'date'].filter((c) => findCommandArg(preamble, c))
}

/** the preamble with its \title, \author and \date set to `front` (in place, as written) */
function applyFront(preamble: string, front: Record<string, string> | undefined): string {
  let out = preamble
  for (const [cmd, value] of Object.entries(front ?? {})) {
    const at = findCommandArg(out, cmd)
    if (at && out.slice(at.open + 1, at.close) !== value) out = out.slice(0, at.open + 1) + value + out.slice(at.close)
  }
  return out
}

/** packages the document class or other packages load already */
const PROVIDES: Record<string, string[]> = {
  amsart: ['amsmath', 'amsfonts', 'amsthm'],
  amsbook: ['amsmath', 'amsfonts', 'amsthm'],
  amsproc: ['amsmath', 'amsfonts', 'amsthm'],
  beamer: ['amsmath', 'amssymb', 'amsfonts', 'xcolor', 'hyperref', 'graphicx', 'amsthm'],
  mathtools: ['amsmath'],
  physics: ['amsmath'],
  amssymb: ['amsfonts'],
  tikz: ['xcolor', 'graphicx', 'pgf'],
  pgfplots: ['tikz', 'xcolor', 'graphicx'],
  'tikz-cd': ['tikz', 'xcolor', 'graphicx'],
  ntheorem: ['amsthm'],
  todonotes: ['xcolor', 'tikz'],
  tcolorbox: ['xcolor', 'tikz'],
  soul: [],
}

/** the packages a preamble loads, with the ones its class and packages bring along */
function loadedPackages(preamble: string): Set<string> {
  const src = uncomment(preamble)
  const loaded = new Set<string>()
  const add = (name: string) => {
    if (!name || loaded.has(name)) return
    loaded.add(name)
    for (const x of PROVIDES[name] ?? []) add(x)
  }
  const cls = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(src)
  if (cls) add(cls[1].trim())
  for (const m of src.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) m[1].split(',').forEach((x) => add(x.trim()))
  return loaded
}

const AMSMATH_ENVS = 'align|gather|multline|flalign|alignat|split|[pbBvV]?matrix|smallmatrix|cases|subequations|equation\\*'
const AMSMATH_CMDS =
  'text|operatorname|dfrac|tfrac|binom|dbinom|tbinom|boxed|iint|iiint|iiiint|idotsint|overset|underset|xrightarrow|xleftarrow|eqref|tag|notag|intertext|substack|genfrac|lvert|rvert|lVert|rVert|implies|impliedby|dddot|ddddot|overleftrightarrow|underleftarrow|underrightarrow|underleftrightarrow|sideset|cfrac|numberwithin|DeclareMathOperator|smash|varGamma|varDelta|varTheta|varLambda|varXi|varPi|varSigma|varUpsilon|varPhi|varPsi|varOmega'
const AMSFONTS_CMDS = 'mathbb|mathfrak'
const AMSSYMB_CMDS =
  'varnothing|leqslant|geqslant|nexists|therefore|because|square|blacksquare|lesssim|gtrsim|checkmark|complement|ltimes|rtimes|triangleq|nmid|nleq|ngeq|nless|ngtr|subsetneq|supsetneq|nsubseteq|nsupseteq|Box|Diamond|lozenge|blacklozenge|measuredangle|sphericalangle|circledast|circledcirc|boxplus|boxtimes|boxminus|boxdot|upharpoonright|downharpoonright|restriction|twoheadrightarrow|twoheadleftarrow|leftrightarrows|rightleftarrows|varpropto|backsim|eqsim|approxeq|lll|ggg|mho|beth|gimel|daleth|digamma|varkappa|hslash|smallsetminus|intercal|curlyvee|curlywedge|veebar|barwedge|doteqdot|risingdotseq|fallingdotseq|thicksim|thickapprox|nsim|ncong|nparallel|nvdash|vDash|Vdash|nvDash|lneq|gneq|lnsim|gnsim|precsim|succsim|circlearrowleft|circlearrowright|curvearrowleft|curvearrowright|dashrightarrow|dashleftarrow|rightsquigarrow|leftrightsquigarrow|blacktriangle|blacktriangledown|blacktriangleleft|blacktriangleright|triangledown|vartriangle|bigstar|Bbbk|eth|ulcorner|urcorner|llcorner|lrcorner|dotplus|divideontimes|centerdot|vartriangleleft|vartriangleright|trianglelefteq|trianglerighteq|ntriangleleft|ntriangleright|leftleftarrows|rightrightarrows|Lsh|Rsh|multimap|pitchfork|shortmid|shortparallel|varsubsetneq|subseteqq|supseteqq|Subset|Supset|maltese|yen|circledR|circledS|lvertneqq|gvertneqq|leqq|geqq|eqslantless|eqslantgtr|lessgtr|gtrless|lesseqgtr|gtreqless|backepsilon|between|blacktriangleleft|nleqslant|ngeqslant|varsupsetneq|nsucc|nprec|lessdot|gtrdot|doublebarwedge|leftthreetimes|rightthreetimes|Cap|Cup|circleddash|angle|diagup|diagdown|backprime|varnothing|nLeftarrow|nRightarrow|nLeftrightarrow|nleftarrow|nrightarrow|nleftrightarrow|looparrowleft|looparrowright|leftarrowtail|rightarrowtail|upuparrows|downdownarrows|Lleftarrow|Rrightarrow'

/** [what the body uses, the package, how it is loaded, packages that do instead] */
const PACKAGE_RULES: [RegExp, string, string, string[]?][] = [
  [new RegExp(`\\\\begin\\{(${AMSMATH_ENVS})\\}|\\\\(${AMSMATH_CMDS})(?![a-zA-Z])`), 'amsmath', '\\usepackage{amsmath}'],
  [new RegExp(`\\\\(${AMSSYMB_CMDS})(?![a-zA-Z])`), 'amssymb', '\\usepackage{amssymb}'],
  [new RegExp(`\\\\(${AMSFONTS_CMDS})(?![a-zA-Z])`), 'amssymb', '\\usepackage{amssymb}', ['amsfonts']],
  [/\\(includegraphics|rotatebox|scalebox|resizebox|reflectbox)(?![a-zA-Z])/, 'graphicx', '\\usepackage{graphicx}', ['graphics']],
  [/\\begin\{(figure|table)\*?\}\[[^\]]*H/, 'float', '\\usepackage{float}'],
  [/\\(toprule|midrule|bottomrule|cmidrule|addlinespace|specialrule)(?![a-zA-Z])/, 'booktabs', '\\usepackage{booktabs}'],
  [/\\(uline|sout|xout|uwave|uuline|dashuline|dotuline)(?![a-zA-Z])/, 'ulem', '\\usepackage[normalem]{ulem}'],
  // color.sty knows named colours; models like HTML and expressions like red!50 are xcolor's
  [/\\(textcolor|color|colorbox|fcolorbox|pagecolor)(?![a-zA-Z])/, 'xcolor', '\\usepackage{xcolor}', ['color']],
  [/\\(textcolor|color|colorbox|fcolorbox|pagecolor)\s*(\[HTML\]|\{[^}]*!)/, 'xcolor', '\\usepackage{xcolor}'],
  [/\\(href|url|hyperref|hypertarget|hyperlink|autoref|nameref|phantomsection)(?![a-zA-Z])/, 'hyperref', '\\usepackage{hyperref}'],
  [/\\(dv|pdv|abs|norm|bra|ket|braket|ketbra|expval|mel|grad|curl|divergence|laplacian|vb|va|vu|Tr|tr|Res|order|eval|comm|acomm|qq)\b/, 'physics', '\\usepackage{physics}'],
  [/\\(SI|si|num|qty|unit|ang|SIrange|numrange|qtyrange)\b/, 'siunitx', '\\usepackage{siunitx}'],
  [/\\bm\b/, 'bm', '\\usepackage{bm}'],
  [/\\(coloneqq|eqqcolon|Coloneqq|mathclap|mathllap|mathrlap|shortintertext|prescript|xmapsto|DeclarePairedDelimiter)\b/, 'mathtools', '\\usepackage{mathtools}'],
  [/\\[bx]?cancel(to)?\b/, 'cancel', '\\usepackage{cancel}'],
  [/\\(mathscr)\b/, 'mathrsfs', '\\usepackage{mathrsfs}'],
  [/\\(mathbbm)\b/, 'bbm', '\\usepackage{bbm}'],
  [/\\hl\b/, 'soul', '\\usepackage{soul}'],
  [/\\begin\{(tikzpicture|tikzcd)\}/, 'tikz', '\\usepackage{tikz}'],
  [/\\begin\{tikzcd\}/, 'tikz-cd', '\\usepackage{tikz-cd}'],
  [/\\begin\{axis\}/, 'pgfplots', '\\usepackage{pgfplots}'],
  [/\\begin\{algorithm\}/, 'algorithm', '\\usepackage{algorithm}'],
  [/\\begin\{algorithmic\}/, 'algpseudocode', '\\usepackage{algpseudocode}'],
  [/\\begin\{multicols\}/, 'multicol', '\\usepackage{multicol}'],
  [/\\(cref|Cref)\b/, 'cleveref', '\\usepackage{cleveref}'],
  [/\\(citep|citet)\b/, 'natbib', '\\usepackage{natbib}'],
  [/\\(todo)\b/, 'todonotes', '\\usepackage{todonotes}'],
  [/\\(ce|pu)\{/, 'mhchem', '\\usepackage[version=4]{mhchem}'],
  [/\\(enquote)\b/, 'csquotes', '\\usepackage{csquotes}'],
  [/\\begin\{(theorem|lemma|proof|definition|corollary|proposition|remark|example|claim|conjecture)\*?\}/, 'amsthm', '\\usepackage{amsthm}', ['ntheorem']],
]
const THEOREM_STYLE: Record<string, string> = { definition: 'definition', example: 'definition', exercise: 'definition', problem: 'definition', remark: 'remark', note: 'remark', notation: 'remark' }

/** \\usepackage and \\newtheorem lines the body needs and `preamble` lacks */
export function neededSetup(body: string, preamble = ''): string[] {
  const loaded = loadedPackages(preamble)
  const out: string[] = []
  const imported = !!preamble.trim()
  for (const [re, pkg, line, instead] of PACKAGE_RULES) {
    if (loaded.has(pkg) || instead?.some((x) => loaded.has(x)) || !re.test(body)) continue
    // never second-guess an imported bibliography or reference set-up
    if (imported && ['natbib', 'cleveref', 'physics'].includes(pkg)) continue
    out.push(line)
    loaded.add(pkg)
    for (const x of PROVIDES[pkg] ?? []) loaded.add(x)
  }
  // theorem-like environments used but never declared
  const declared = new Set([...uncomment(preamble).matchAll(/\\(?:new|declare)theorem\*?\s*\{([^}]+)\}/g)].map((m) => m[1].trim()))
  const used = new Set([...body.matchAll(/\\begin\{([a-zA-Z]+)\*?\}/g)].map((m) => m[1]))
  const lines: Record<string, string[]> = { plain: [], definition: [], remark: [] }
  for (const env of used) {
    if (env === 'proof' || declared.has(env) || !THEOREM_ENVS.has(env)) continue
    lines[THEOREM_STYLE[env] ?? 'plain'].push(`\\newtheorem{${env}}{${THEOREM_ENVS.get(env)}}`)
  }
  for (const style of ['plain', 'definition', 'remark']) if (lines[style].length) out.push(`\\theoremstyle{${style}}`, ...lines[style])
  return out
}
const THEOREM_ENVS = new Map(Object.entries({
  theorem: 'Theorem', lemma: 'Lemma', proposition: 'Proposition', corollary: 'Corollary', definition: 'Definition', remark: 'Remark',
  example: 'Example', claim: 'Claim', conjecture: 'Conjecture', exercise: 'Exercise', note: 'Note', notation: 'Notation', problem: 'Problem',
  fact: 'Fact', observation: 'Observation', assumption: 'Assumption', axiom: 'Axiom', hypothesis: 'Hypothesis', question: 'Question',
}))

/** The preamble of a document made in the editor: the app's page layout, and the packages the body uses. */
export function makePreamble(settings: DocSettings, title = '', custom?: string, body = '', front?: Record<string, string>, keepClass = false): string {
  if (custom && custom.trim()) return mergePreamble(custom, settings, body, front, keepClass)
  const opts = [`${settings.fontSize}pt`, settings.paper === 'a4' ? 'a4paper' : 'letterpaper']
  const base = [
    `% ${title || 'Untitled'} — ${VLX_MARK}`,
    `\\documentclass[${opts.join(',')}]{${settings.docClass}}`,
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{lmodern}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{parskip}',
  ].join('\n')
  return [base, ...neededSetup(body, base), ...(settings.numberSections ? [] : ['\\setcounter{secnumdepth}{0}'])].join('\n')
}

/**
 * An imported preamble, kept as written: the class options change only where the document's settings were changed
 * in the editor, \title, \author and \date take the editor's text in place, and packages the body uses but the
 * preamble does not load are added at its end.
 */
export function mergePreamble(custom: string, settings: DocSettings, body = '', front?: Record<string, string>, keepClass = false): string {
  let out = applyFront(custom.replace(/\s+$/, ''), front)
  if (!keepClass) out = out.replace(/\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/, (whole, opts: string | undefined, cls: string) => {
    const list = (opts ?? '').split(',').map((o) => o.trim()).filter(Boolean)
    let changed = false
    // the size: the classes' default is 10pt; sizes the editor cannot show (9pt, 14pt…) are left alone
    const sizeAt = list.findIndex((o) => /^\d+pt$/.test(o))
    const size = sizeAt >= 0 ? parseInt(list[sizeAt]) : 10
    if ([10, 11, 12].includes(size) && size !== settings.fontSize) {
      if (sizeAt >= 0) list[sizeAt] = `${settings.fontSize}pt`
      else list.unshift(`${settings.fontSize}pt`)
      changed = true
    }
    // the paper: letter unless a4paper (other papers the editor cannot show are left alone)
    const paperAt = list.findIndex((o) => /paper$/.test(o))
    const paper = paperAt < 0 ? 'letter' : list[paperAt] === 'a4paper' ? 'a4' : list[paperAt] === 'letterpaper' ? 'letter' : null
    if (paper && paper !== settings.paper) {
      const p = settings.paper === 'a4' ? 'a4paper' : 'letterpaper'
      if (paperAt >= 0) list[paperAt] = p
      else list.push(p)
      changed = true
    }
    return changed ? `\\documentclass[${list.join(',')}]{${cls}}` : whole
  })
  const missing = neededSetup(body, out)
  if (!keepClass && !settings.numberSections && !/secnumdepth/.test(uncomment(out))) missing.push('\\setcounter{secnumdepth}{0}')
  if (missing.length) out += `\n${missing.join('\n')}`
  return out
}

export interface DocumentParts {
  /** the document's title (the first line of a document made here) */
  title?: string
  /** the imported preamble, kept as written */
  preamble?: string
  /** what followed \end{document} */
  trailer?: string
  /** folder of the main file */
  baseDir?: string
  /** bodies of the other files of the project (\input), for the packages they need */
  others?: string
  /** a sub-file with a preamble of its own (subfiles, standalone): its class line is the main file's business */
  sub?: boolean
}

/** A complete .tex file: preamble, body and what followed \end{document}. */
export function toLatexDocument(doc: JSONContent, settings: DocSettings, parts: DocumentParts = {}): LatexExport {
  const custom = parts.preamble?.trim() ? parts.preamble : undefined
  const { tex: body, images, front } = toLatexBody(doc, settings, parts.baseDir ?? '', custom)
  const pre = makePreamble(settings, parts.title ?? '', custom, parts.others ? `${body}\n${parts.others}` : body, front, parts.sub)
  return { tex: `${pre}\n\n\\begin{document}\n\n${body}\n\n\\end{document}\n${parts.trailer ?? ''}`, images }
}

export function toLatex(doc: JSONContent, settings: DocSettings, title = '', customPreamble?: string): LatexExport {
  return toLatexDocument(doc, settings, { title, preamble: customPreamble })
}

export function dataUrlToBytes(src: string): Uint8Array {
  const comma = src.indexOf(',')
  const meta = src.slice(0, comma)
  const data = src.slice(comma + 1)
  if (meta.includes(';base64')) {
    const bin = atob(data)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return new TextEncoder().encode(decodeURIComponent(data))
}
