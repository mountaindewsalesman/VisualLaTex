import { textCaseLatex } from './textcase'
import { vspaceLatex } from './vspace'
import type { JSONContent } from '@tiptap/core'
import { normalizeMath, mathColorsToXcolor } from './aliases'

export interface DocSettings {
  paper: 'letter' | 'a4'
  fontSize: 10 | 11 | 12
  numberSections: boolean
  docClass: 'article' | 'report'
  /** words the spell checker accepts in this document */
  dictionary?: string[]
}

export const DEFAULT_SETTINGS: DocSettings = { paper: 'letter', fontSize: 11, numberSections: true, docClass: 'article' }

/** LaTeX size commands and the relative size (em) the editor shows them at. */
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

/** Clean up MathLive-specific output so any LaTeX distribution accepts it. */
export function cleanMath(latex: string): string {
  return mathColorsToXcolor(normalizeMath(latex))
    .replace(/\\placeholder(\[[^\]]*\])?\{[^}]*\}/g, '{}')
    .replace(/\\differentialD/g, '\\mathrm{d}')
    .replace(/\\capitalDifferentialD/g, '\\mathrm{D}')
    .replace(/\\exponentialE/g, '\\mathrm{e}')
    .replace(/\\imaginaryI/g, '\\mathrm{i}')
    .replace(/\\imaginaryJ/g, '\\mathrm{j}')
    .replace(/\\mathstrut/g, '')
    .trim()
}

interface Ctx {
  images: { name: string; src: string }[]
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

function wrapMarks(text: string, marks: JSONContent['marks']): string {
  let out = text
  for (const m of marks ?? []) {
    switch (m.type) {
      case 'bold':
        out = `\\textbf{${out}}`
        break
      case 'italic':
        out = `\\textit{${out}}`
        break
      case 'underline':
        out = `\\uline{${out}}`
        break
      case 'strike':
        out = `\\sout{${out}}`
        break
      case 'code':
        out = `\\texttt{${out}}`
        break
      case 'link':
        out = `\\href{${String(m.attrs?.href ?? '').replace(/([%#\\])/g, '\\$1')}}{${out}}`
        break
      case 'textCase':
        out = textCaseLatex(String(m.attrs?.case ?? 'upper'), out)
        break
      case 'textStyle': {
        const color = m.attrs?.color as string | undefined
        if (color) {
          const hex = toHex(color)
          if (hex) out = `\\textcolor[HTML]{${hex}}{${out}}`
        }
        const size = sizeCmdFromCss(m.attrs?.fontSize)
        if (size) out = `{\\${size} ${out}}`
        break
      }
    }
  }
  return out
}

function toHex(color: string): string | null {
  const c = color.trim()
  let m = /^#([0-9a-f]{3})$/i.exec(c)
  if (m) return m[1].split('').map((x) => x + x).join('').toUpperCase()
  m = /^#([0-9a-f]{6})$/i.exec(c)
  if (m) return m[1].toUpperCase()
  m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(c)
  if (m) return [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase()
  return null
}

function inline(nodes: JSONContent[] | undefined, ctx: Ctx): string {
  if (!nodes) return ''
  let out = ''
  nodes.forEach((n, i) => {
    switch (n.type) {
      case 'text':
        out += wrapMarks(escapeText(n.text ?? ''), n.marks)
        break
      case 'mathInline':
        out += `$${cleanMath(n.attrs?.latex ?? '')}$`
        break
      case 'hardBreak':
        out += i === 0 ? '\\mbox{}\\\\\n' : '\\\\\n'
        break
      case 'footnote':
        out += `\\${n.attrs?.thanks ? 'thanks' : 'footnote'}{${String(n.attrs?.latex ?? '')}}`
        break
      case 'rawInline': {
        const l = String(n.attrs?.latex ?? '')
        if (l === '\\and') {
          out += ' \\and '
          break
        }
        const next = nodes[i + 1]
        // a bare control word glued to following letters needs a terminator
        // a bare control word (or a theorem head like \sol[note]) glued to following letters gets a space
        out += l + (/\\[a-zA-Z]+(\[[^\]]*\])?$/.test(l) && next?.type === 'text' && /^[a-zA-Z]/.test(next.text ?? '') ? ' ' : '')
        break
      }
      default:
        out += inline(n.content, ctx)
    }
  })
  return out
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
      const body = inline(n.content, ctx)
      return body.trim() === '' ? '\\vspace{\\baselineskip}' : body
    }
    case 'title':
      return `{\\LARGE\\bfseries ${inline(n.content, ctx)}\\par}`
    case 'heading': {
      const level = Math.min(3, Math.max(1, n.attrs?.level ?? 1))
      const star = settings.numberSections && !n.attrs?.star ? '' : '*'
      const cmd = n.attrs?.cmd || HEADINGS[level - 1]
      return `\\${cmd}${star}{${inline(n.content, ctx)}}${n.attrs?.label ? `\\label{${n.attrs.label}}` : ''}`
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
            const label = inline(nodes.slice(0, k).map((x) => ({ ...x, marks: x.marks?.filter((m) => m.type !== 'descLabel') })), ctx)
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
        return `\\begin{figure}${fps ? `[${fps}]` : ''}\n  ${placement}\n  ${graphic}${caption ? `\n  \\caption{${escapeText(caption)}}` : ''}${label}\n\\end{figure}`
      }
      if (caption || label) {
        return `\\begin{figure}[H]\n  ${placement}\n  ${graphic}${caption ? `\n  \\caption{${escapeText(caption)}}` : ''}${label}\n\\end{figure}`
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
      const ruleCmd = (t: string) => (t === 'h' ? '\\hline' : t === 'top' ? '\\toprule' : t === 'mid' ? '\\midrule' : t === 'bot' ? '\\bottomrule' : '')
      const lines = rows.map((r) => {
        const rc = r.content ?? []
        let col = 1
        const clines: string[] = []
        const cells = rc.map((c, ci) => {
          const txt = (c.content ?? []).map((p) => (p.type === 'paragraph' ? inline(p.content, ctx) : block(p, ctx, settings))).join(' ')
          const body = c.type === 'tableHeader' && txt ? `\\textbf{${txt}}` : txt
          const span = spanOf(c)
          if (c.attrs?.ct) clines.push(`\\cline{${col}-${col + span - 1}}`)
          const mine = cellSpec(c, ci === rc.length - 1)
          const colSpec = colSpecs[plain ? col - 1 : ci]
          col += span
          return span === 1 && mine === colSpec ? body : `\\multicolumn{${span}}{${mine}}{${body}}`
        })
        const rules = String(r.attrs?.rules ?? 'h')
          .split(' ')
          .map(ruleCmd)
          .filter(Boolean)
        return [...rules, ...clines].map((x) => `${x}\n`).join('') + `${cells.join(' & ')} \\\\`
      })
      const end = String(n.attrs?.end ?? 'h')
        .split(' ')
        .map(ruleCmd)
        .filter(Boolean)
        .join('\n')
      const tab = `\\begin{tabular}{${spec}}\n${lines.join('\n')}${end ? `\n${end}` : ''}\n\\end{tabular}`
      const place = n.attrs?.place ?? 'center'
      if (n.attrs?.float) {
        const cap = n.attrs?.caption != null ? `\\caption{${String(n.attrs.caption).replace(/([&%$#_])/g, '\\$1')}}` : ''
        const lab = n.attrs?.label ? `\n\\label{${n.attrs.label}}` : ''
        const above = n.attrs?.cappos === 'above'
        const fps = n.attrs?.fps === null || n.attrs?.fps === undefined ? '[h]' : n.attrs.fps ? `[${n.attrs.fps}]` : ''
        return `\\begin{table}${fps}\n${place === 'center' ? '\\centering\n' : ''}${above && cap ? `${cap}\n` : ''}${tab}${!above && cap ? `\n${cap}` : ''}${lab}\n\\end{table}`
      }
      if (place === 'center') return `\\begin{center}\n${tab}\n\\end{center}`
      return place === 'left' ? `\\noindent${tab}` : tab
    }
    default:
      return blocks(n.content, ctx, settings)
  }
}

function blocks(nodes: JSONContent[] | undefined, ctx: Ctx, settings: DocSettings): string {
  if (!nodes) return ''
  const out: string[] = []
  let i = 0
  while (i < nodes.length) {
    if (nodes[i].type === 'title' && nodes[i].attrs?.maketitle) {
      // \title, \author, \date and \maketitle, as the document had them
      const t = nodes[i++]
      const lines = [`\\title{${inline(t.content, ctx)}}`]
      while (i < nodes.length && nodes[i].type === 'paragraph' && (nodes[i].attrs?.role === 'author' || nodes[i].attrs?.role === 'date')) {
        const p = nodes[i++]
        lines.push(`\\${p.attrs!.role}{${inline(p.content, ctx).replace(/\s*\u2003\u2003\s*/g, ' \\and ')}}`)
      }
      if (t.attrs?.nodate && !lines.some((l) => l.startsWith('\\date'))) lines.push('\\date{}')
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
      // a paragraph continuing after a display is written without a blank line
      if (nodes[i].type === 'paragraph' && nodes[i].attrs?.cont && out.length) out[out.length - 1] += `\n${block(nodes[i], ctx, settings)}`
      else out.push(block(nodes[i], ctx, settings))
      i++
    }
  }
  return out.join('\n\n')
}

export interface LatexExport {
  tex: string
  images: { name: string; src: string }[]
}

/** Body of a document (what goes between \\begin{document} and \\end{document}). */
export function toLatexBody(doc: JSONContent, settings: DocSettings, baseDir = ''): LatexExport {
  const ctx: Ctx = { images: [], baseDir }
  // trim trailing empty paragraphs (the editor always keeps one)
  const content = [...(doc.content ?? [])]
  while (content.length && content[content.length - 1].type === 'paragraph' && !content[content.length - 1].content?.length) content.pop()
  return { tex: blocks(content, ctx, settings), images: ctx.images }
}

export const VLX_MARK = 'created with Visual LaTeX'

const REQUIRED_PACKAGES: [string, string][] = [
  ['amsmath', '\\usepackage{amsmath}'],
  ['amssymb', '\\usepackage{amssymb}'],
  ['graphicx', '\\usepackage{graphicx}'],
  ['float', '\\usepackage{float}'],
  ['ulem', '\\usepackage[normalem]{ulem}'],
  ['xcolor', '\\usepackage{xcolor}'],
  ['hyperref', '\\usepackage{hyperref}'],
]

/** packages (and set-up lines) a document body needs beyond the basics */
const PACKAGE_RULES: [RegExp, string, string][] = [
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
  [/\\begin\{(theorem|lemma|proof|definition|corollary|proposition|remark|example|claim|conjecture)\*?\}/, 'amsthm', '\\usepackage{amsthm}'],
]
const THEOREM_STYLE: Record<string, string> = { definition: 'definition', example: 'definition', exercise: 'definition', problem: 'definition', remark: 'remark', note: 'remark', notation: 'remark' }

/** \\usepackage and \\newtheorem lines the body needs and `preamble` lacks */
export function neededSetup(body: string, preamble = ''): string[] {
  const loaded = new Set<string>()
  for (const m of preamble.matchAll(/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{([^}]*)\}/g)) m[1].split(',').forEach((x) => loaded.add(x.trim()))
  const out: string[] = []
  const imported = !!preamble.trim()
  for (const [re, pkg, line] of PACKAGE_RULES) {
    if (loaded.has(pkg) || !re.test(body)) continue
    // never second-guess an imported bibliography or reference set-up
    if (imported && ['natbib', 'cleveref', 'physics'].includes(pkg)) continue
    if (pkg === 'amsthm' && loaded.has('ntheorem')) continue
    if (pkg === 'tikz-cd' || pkg === 'pgfplots') if (!loaded.has('tikz')) loaded.add('tikz')
    out.push(line)
    loaded.add(pkg)
  }
  // theorem-like environments used but never declared
  const declared = new Set([...preamble.matchAll(/\\(?:new|declare)theorem\*?\s*\{([^}]+)\}/g)].map((m) => m[1].trim()))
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

export function makePreamble(settings: DocSettings, title = '', custom?: string, body = ''): string {
  if (custom && custom.trim()) return mergePreamble(custom, settings, body)
  const extra = neededSetup(body)
  const opts = [`${settings.fontSize}pt`, settings.paper === 'a4' ? 'a4paper' : 'letterpaper']
  return [
    `% ${title || 'Untitled'} — ${VLX_MARK}`,
    `\\documentclass[${opts.join(',')}]{${settings.docClass}}`,
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{lmodern}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{graphicx}',
    '\\usepackage{float}',
    '\\usepackage[normalem]{ulem}',
    '\\usepackage{xcolor}',
    '\\usepackage{parskip}',
    '\\usepackage{hyperref}',
    ...extra,
    ...(settings.numberSections ? [] : ['\\setcounter{secnumdepth}{0}']),
  ].join('\n')
}

/** Keeps an imported preamble, updating paper/size options and adding packages the editor needs. */
export function mergePreamble(custom: string, settings: DocSettings, body = ''): string {
  let out = custom.replace(/\s+$/, '')
  out = out.replace(/\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/, (_m, opts: string | undefined, cls: string) => {
    const keep = (opts ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o && !/^\d+pt$/.test(o) && !/paper$/.test(o))
    return `\\documentclass[${[`${settings.fontSize}pt`, settings.paper === 'a4' ? 'a4paper' : 'letterpaper', ...keep].join(',')}]{${cls}}`
  })
  const loaded = new Set<string>()
  for (const m of out.matchAll(/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{([^}]*)\}/g)) m[1].split(',').forEach((x) => loaded.add(x.trim()))
  const missing = REQUIRED_PACKAGES.filter(([name]) => !loaded.has(name)).map(([, line]) => line)
  missing.push(...neededSetup(body, out))
  if (!settings.numberSections && !/secnumdepth/.test(out)) missing.push('\\setcounter{secnumdepth}{0}')
  if (missing.length) out += `\n% added by Visual LaTeX\n${missing.join('\n')}`
  return out
}

export function toLatex(doc: JSONContent, settings: DocSettings, title = '', customPreamble?: string): LatexExport {
  const { tex: body, images } = toLatexBody(doc, settings)
  const tex = `${makePreamble(settings, title, customPreamble, body)}\n\n\\begin{document}\n\n${body}\n\n\\end{document}\n`
  return { tex, images }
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
