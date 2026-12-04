import { createLowlight, common } from 'lowlight'
import latex from 'highlight.js/lib/languages/latex'
import type { Root, RootContent } from 'hast'

/** Shared highlighter: highlight.js "common" languages plus LaTeX. */
export const lowlight = createLowlight(common)
lowlight.register({ latex })
lowlight.registerAlias({ latex: ['tex', 'sty', 'cls', 'ltx', 'dtx'] })

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function toHtml(nodes: RootContent[]): string {
  let out = ''
  for (const n of nodes) {
    if (n.type === 'text') out += esc(n.value)
    else if (n.type === 'element') {
      const cls = ((n.properties?.className as string[] | undefined) ?? []).join(' ')
      out += `<span class="${cls}">${toHtml(n.children as RootContent[])}</span>`
    }
  }
  return out
}

/** Language for a file name ('' when it should stay plain). */
export function languageFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    tex: 'latex', sty: 'latex', cls: 'latex', ltx: 'latex', bbx: 'latex', cbx: 'latex', def: 'latex', clo: 'latex', tikz: 'latex',
    bib: 'bib', py: 'python', js: 'javascript', ts: 'typescript', json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml',
    lua: 'lua', xml: 'xml', csv: '', txt: '', latexmkrc: 'perl', sh: 'bash', r: 'r', m: 'matlab',
  }
  return map[ext] ?? ''
}

/** BibTeX is not in highlight.js; a few rules are enough. */
function bib(src: string): string {
  return src
    .split(/(@\w+|%[^\n]*|\b[\w-]+(?=\s*=)|"(?:[^"\\]|\\.)*"|\b\d+\b)/g)
    .map((part, i) => {
      if (i % 2 === 0) return esc(part)
      if (part.startsWith('@')) return `<span class="hljs-keyword">${esc(part)}</span>`
      if (part.startsWith('%')) return `<span class="hljs-comment">${esc(part)}</span>`
      if (part.startsWith('"')) return `<span class="hljs-string">${esc(part)}</span>`
      if (/^\d+$/.test(part)) return `<span class="hljs-number">${part}</span>`
      return `<span class="hljs-attr">${esc(part)}</span>`
    })
    .join('')
}

export function highlightHtml(code: string, lang: string): string {
  if (!lang) return esc(code)
  if (lang === 'bib') return bib(code)
  try {
    const tree: Root = lowlight.highlight(lang, code)
    return toHtml(tree.children)
  } catch {
    return esc(code)
  }
}

/**
 * Turns a <textarea> into a code editor with syntax colouring: a highlighted
 * <pre> sits under a transparent textarea that keeps native editing.
 */
export function codeEditor(textarea: HTMLTextAreaElement) {
  const wrap = document.createElement('div')
  wrap.className = 'code-wrap'
  const pre = document.createElement('pre')
  pre.className = 'code-hl'
  pre.setAttribute('aria-hidden', 'true')
  textarea.replaceWith(wrap)
  wrap.append(pre, textarea)
  textarea.classList.add('code-input')
  textarea.spellcheck = false
  let lang = ''
  let raf = 0
  const paint = () => {
    raf = 0
    // a trailing newline needs a character after it to take up a line
    pre.innerHTML = highlightHtml(textarea.value, lang) + '\n '
    pre.scrollTop = textarea.scrollTop
    pre.scrollLeft = textarea.scrollLeft
  }
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(paint)
  }
  textarea.addEventListener('input', schedule)
  textarea.addEventListener('scroll', () => {
    pre.scrollTop = textarea.scrollTop
    pre.scrollLeft = textarea.scrollLeft
  })
  return {
    setLanguage(l: string) {
      lang = l
      paint()
    },
    /** call after setting textarea.value from code */
    refresh: paint,
  }
}
