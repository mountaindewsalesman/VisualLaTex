import type { JSONContent } from '@tiptap/core'
import { normalizeMath } from './aliases'

export interface DocSettings {
  paper: 'letter' | 'a4'
  fontSize: 10 | 11 | 12
  numberSections: boolean
  docClass: 'article' | 'report'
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
  return normalizeMath(latex)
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
      const star = settings.numberSections ? '' : '*'
      return `\\${HEADINGS[level - 1]}${star}{${inline(n.content, ctx)}}`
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
      if (n.attrs?.numbered) return `\\begin{equation}\n  ${tex}\n\\end{equation}`
      return `\\[\n  ${tex}\n\\]`
    }
    case 'bulletList':
    case 'orderedList': {
      const env = n.type === 'bulletList' ? 'itemize' : 'enumerate'
      const items = (n.content ?? []).map((li) => {
        const parts = (li.content ?? []).map((c) => block(c, ctx, settings))
        return `\\item ${parts.join('\n\n')}`
      })
      return `\\begin{${env}}\n${indent(items.join('\n'))}\n\\end{${env}}`
    }
    case 'blockquote':
      return `\\begin{quote}\n${indent(blocks(n.content, ctx, settings))}\n\\end{quote}`
    case 'codeBlock': {
      const text = (n.content ?? []).map((t) => t.text ?? '').join('')
      return `\\begin{verbatim}\n${text}\n\\end{verbatim}`
    }
    case 'horizontalRule':
      return '\\noindent\\rule{\\linewidth}{0.4pt}'
    case 'pageBreak':
      return '\\newpage'
    case 'figure': {
      const file = uniqueImageName(ctx, n.attrs?.src ?? '', n.attrs?.name ?? 'image')
      const width = Number(n.attrs?.width ?? 0.6).toFixed(2)
      const align = n.attrs?.align ?? 'center'
      const placement = align === 'left' ? '\\raggedright' : align === 'right' ? '\\raggedleft' : '\\centering'
      const graphic = `\\includegraphics[width=${width}\\linewidth]{${file}}`
      const caption = (n.attrs?.caption ?? '').trim()
      if (caption) {
        return `\\begin{figure}[H]\n  ${placement}\n  ${graphic}\n  \\caption{${escapeText(caption)}}\n\\end{figure}`
      }
      return `{${placement}\n${graphic}\\par}`
    }
    case 'table': {
      const rows = n.content ?? []
      const cols = Math.max(1, ...rows.map((r) => (r.content ?? []).reduce((a, c) => a + (c.attrs?.colspan ?? 1), 0)))
      const lines = rows.map((r) => {
        const cells = (r.content ?? []).map((c) => {
          const txt = (c.content ?? []).map((p) => (p.type === 'paragraph' ? inline(p.content, ctx) : block(p, ctx, settings))).join(' ')
          const body = c.type === 'tableHeader' && txt ? `\\textbf{${txt}}` : txt
          const span = c.attrs?.colspan ?? 1
          return span > 1 ? `\\multicolumn{${span}}{|l|}{${body}}` : body
        })
        return `${cells.join(' & ')} \\\\ \\hline`
      })
      return `\\begin{center}\n\\begin{tabular}{|${'l|'.repeat(cols)}}\n\\hline\n${lines.join('\n')}\n\\end{tabular}\n\\end{center}`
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
      out.push(block(nodes[i], ctx, settings))
      i++
    }
  }
  return out.join('\n\n')
}

export interface LatexExport {
  tex: string
  images: { name: string; src: string }[]
}

export function toLatex(doc: JSONContent, settings: DocSettings, title = ''): LatexExport {
  const ctx: Ctx = { images: [] }
  // trim trailing empty paragraphs (the editor always keeps one)
  const content = [...(doc.content ?? [])]
  while (content.length && content[content.length - 1].type === 'paragraph' && !content[content.length - 1].content?.length) content.pop()
  const body = blocks(content, ctx, settings)
  const opts = [`${settings.fontSize}pt`, settings.paper === 'a4' ? 'a4paper' : 'letterpaper']
  const preamble = [
    `% ${title || 'Untitled'} — created with Visual LaTeX`,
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
    ...(settings.numberSections ? [] : ['\\setcounter{secnumdepth}{0}']),
  ]
  const tex = `${preamble.join('\n')}\n\n\\begin{document}\n\n${body}\n\n\\end{document}\n`
  return { tex, images: ctx.images }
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
