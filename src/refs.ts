import type { JSONContent } from '@tiptap/core'
import type { Suggestion } from './popover'

/*
 * Where \cite keys and \ref labels come from: the .bib files and \bibitem entries
 * of the project, and the \label names in its documents. main.ts supplies the
 * sources (the live editor document replaces the saved copy of the open file).
 */

export const refHooks: {
  /** the visually edited documents, the open one as it is now */
  docs: () => JSONContent[]
  /** text of the project's plain-text files by path */
  texts: () => Record<string, string>
} = { docs: () => [], texts: () => ({}) }

function walk(n: JSONContent, fn: (n: JSONContent) => void) {
  fn(n)
  n.content?.forEach((c) => walk(c, fn))
}

const flat = (n: JSONContent): string => (n.type === 'text' ? (n.text ?? '') : (n.content ?? []).map(flat).join(''))
const clip = (s: string, max = 70) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/* ------------------------------------------------------------- citations */

export function parseBib(text: string, path = ''): Suggestion[] {
  const out: Suggestion[] = []
  const re = /@([A-Za-z]+)\s*[{(]\s*([^,\s{}]+)\s*,/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const type = m[1].toLowerCase()
    if (['comment', 'string', 'preamble'].includes(type)) continue
    const start = m.index + m[0].length
    const next = text.indexOf('\n@', start)
    const body = text.slice(start, next < 0 ? undefined : next)
    const field = (name: string) => {
      const f = new RegExp(`\\b${name}\\s*=\\s*(?:\\{((?:[^{}]|\\{[^{}]*\\})*)\\}|"([^"]*)"|([\\w.-]+))`, 'i').exec(body)
      return (f?.[1] ?? f?.[2] ?? f?.[3] ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
    }
    const title = field('title')
    const author = field('author')
    const year = field('year') || field('date').slice(0, 4)
    const first = author.split(/\s+and\s+/)[0]
    const who = author ? (first.includes(',') ? first.split(',')[0] : first.split(' ').pop()!) + (author.includes(' and ') ? ' et al.' : '') : ''
    const detail = [who && year ? `${who} (${year})` : who || year, clip(title)].filter(Boolean).join(': ')
    out.push({ label: m[2], value: m[2], detail: detail || `${type}${path ? ` in ${path}` : ''}` })
  }
  return out
}

export function citeSuggestions(): Suggestion[] {
  const seen = new Set<string>()
  const out: Suggestion[] = []
  const add = (s: Suggestion) => {
    if (seen.has(s.value)) return
    seen.add(s.value)
    out.push(s)
  }
  for (const [path, text] of Object.entries(refHooks.texts())) {
    if (/\.bib(tex)?$/i.test(path)) parseBib(text, path).forEach(add)
    else for (const s of bibitems(text)) add(s)
  }
  for (const doc of refHooks.docs()) {
    walk(doc, (n) => {
      const src = typeof n.attrs?.latex === 'string' ? n.attrs.latex : n.type === 'text' ? n.text : ''
      if (src && src.includes('\\bibitem')) bibitems(src).forEach(add)
    })
  }
  return out
}

function bibitems(text: string): Suggestion[] {
  const out: Suggestion[] = []
  const re = /\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}\s*([^\\]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) out.push({ label: m[1].trim(), value: m[1].trim(), detail: clip(m[2].replace(/\s+/g, ' ').trim()) || 'bibitem' })
  return out
}

/* ------------------------------------------------------------ references */

export interface LabelInfo {
  /** 'equation' labels are referenced with \eqref */
  kind: string
}

export function labelSuggestions(): Suggestion<LabelInfo>[] {
  const out: Suggestion<LabelInfo>[] = []
  const seen = new Set<string>()
  const add = (key: string, kind: string, what: string) => {
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ label: key, value: key, detail: `${kind}${what ? `: ${clip(what)}` : ''}`, data: { kind } })
  }
  for (const doc of refHooks.docs()) {
    walk(doc, (n) => {
      const lab = typeof n.attrs?.label === 'string' ? n.attrs.label : ''
      if (lab) {
        if (n.type === 'heading') add(lab, 'section', flat(n))
        else if (n.type === 'mathDisplay') add(lab, 'equation', String(n.attrs?.latex ?? '').replace(/\s+/g, ' '))
        else if (n.type === 'figure') add(lab, 'figure', String(n.attrs?.caption ?? ''))
        else if (n.type === 'table') add(lab, 'table', String(n.attrs?.caption ?? ''))
        else add(lab, n.type ?? 'item', flat(n))
      }
      if (n.type === 'rawInline' && typeof n.attrs?.latex === 'string') {
        for (const m of n.attrs.latex.matchAll(/\\label\{([^}]+)\}/g)) add(m[1], 'label', '')
      }
      if (n.type === 'rawBlock' && typeof n.attrs?.latex === 'string') {
        for (const m of n.attrs.latex.matchAll(/\\label\{([^}]+)\}/g)) add(m[1], 'label', 'in raw LaTeX')
      }
    })
  }
  return out
}

/** command and braces of an existing inline command: \cite[p. 3]{a,b} */
export function parseRefCommand(latex: string): { cmd: string; opts: string; keys: string } | null {
  const m = /^\\([A-Za-z]+\*?)((?:\s*\[[^\]]*\])*)\s*\{([^{}]*)\}$/.exec(latex.trim())
  return m ? { cmd: m[1], opts: m[2], keys: m[3] } : null
}

export const isCiteCmd = (cmd: string) => /^(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?$/.test(cmd)
export const isRefCmd = (cmd: string) => /^(?:ref|eqref|autoref|cref|Cref|pageref|nameref|vref)\*?$/.test(cmd)
