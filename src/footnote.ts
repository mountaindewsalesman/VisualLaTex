import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { convertLatexToMarkup } from 'mathlive'
import 'mathlive/static.css'

/*
 * \footnote{…}: a numbered mark in the text; the note itself is set at the
 * bottom of its page by the pagination (see pages.ts), as LaTeX does.
 * The note is kept as LaTeX and edited in a small box under the mark.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Light LaTeX-to-HTML for short text such as footnotes: math, emphasis, quotes, escapes. */
export function textLatexToHtml(latex: string): string {
  let out = ''
  let i = 0
  const s = latex
  const group = (from: number): [string, number] => {
    let d = 0
    for (let j = from; j < s.length; j++) {
      if (s[j] === '\\') j++
      else if (s[j] === '{') d++
      else if (s[j] === '}' && --d === 0) return [s.slice(from + 1, j), j + 1]
    }
    return [s.slice(from + 1), s.length]
  }
  while (i < s.length) {
    const c = s[i]
    if (c === '$') {
      const dbl = s[i + 1] === '$'
      const start = i + (dbl ? 2 : 1)
      let j = start
      while (j < s.length && s[j] !== '$') j += s[j] === '\\' ? 2 : 1
      try {
        out += convertLatexToMarkup(s.slice(start, j))
      } catch {
        out += esc(s.slice(start, j))
      }
      i = j + (dbl ? 2 : 1)
      continue
    }
    if (c === '\\') {
      const m = /^\\([a-zA-Z]+|.)\s*/.exec(s.slice(i))!
      const name = m[1]
      i += m[0].length
      const wrap: Record<string, [string, string]> = {
        emph: ['<i>', '</i>'], textit: ['<i>', '</i>'], textsl: ['<i>', '</i>'], textbf: ['<b>', '</b>'],
        texttt: ['<code>', '</code>'], textsc: ['<span style="font-variant:small-caps">', '</span>'],
        underline: ['<u>', '</u>'], textrm: ['', ''], text: ['', ''], mbox: ['', ''], url: ['<span class="url">', '</span>'],
      }
      if (name in wrap && s[i] === '{') {
        const [inner, next] = group(i)
        out += wrap[name][0] + textLatexToHtml(inner) + wrap[name][1]
        i = next
      } else if (name === 'href' && s[i] === '{') {
        const [, next] = group(i)
        const [text, n2] = s[next] === '{' ? group(next) : ['', next]
        out += textLatexToHtml(text)
        i = n2
      } else if (/^[%&$#_{}~^ ]$/.test(name)) out += esc(name === '~' ? '~' : name)
      else if (name === 'ldots' || name === 'dots') out += '…'
      else if (name === 'today') out += new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      else if (name === '\\' || name === 'newline') out += '<br>'
      else if (name === 'LaTeX') out += 'LaTeX'
      else if (name === 'TeX') out += 'TeX'
      // other commands: drop the command, keep their text
      continue
    }
    if (c === '{' || c === '}') {
      i++
      continue
    }
    if (c === '~') {
      out += '&nbsp;'
      i++
      continue
    }
    if (s.startsWith('``', i)) {
      out += '“'
      i += 2
      continue
    }
    if (s.startsWith("''", i)) {
      out += '”'
      i += 2
      continue
    }
    if (s.startsWith('---', i)) {
      out += '—'
      i += 3
      continue
    }
    if (s.startsWith('--', i)) {
      out += '–'
      i += 2
      continue
    }
    out += esc(c)
    i++
  }
  return out
}

let openEditor: (() => void) | null = null

/** a small floating box to edit a footnote's LaTeX */
function editNote(anchor: HTMLElement, value: string, done: (v: string | null) => void) {
  openEditor?.()
  const box = document.createElement('div')
  box.className = 'fn-editor'
  const ta = document.createElement('textarea')
  ta.value = value
  ta.spellcheck = true
  const hint = document.createElement('div')
  hint.className = 'fn-editor-hint'
  hint.textContent = 'Footnote · LaTeX, $math$ allowed · Enter to save, Esc to cancel'
  box.append(ta, hint)
  document.body.append(box)
  const r = anchor.getBoundingClientRect()
  box.style.left = `${Math.max(8, Math.min(window.innerWidth - 380, r.left - 20))}px`
  box.style.top = `${r.bottom + 6}px`
  ta.focus()
  ta.select()
  let closed = false
  const close = (v: string | null) => {
    if (closed) return
    closed = true
    openEditor = null
    box.remove()
    done(v)
  }
  openEditor = () => close(ta.value)
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      close(ta.value)
    } else if (e.key === 'Escape') close(null)
  })
  ta.addEventListener('blur', () => setTimeout(() => close(ta.value), 0))
}

export const Footnote = Node.create({
  name: 'footnote',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    // thanks: \thanks in \maketitle, marked with symbols and not counted among the footnotes
    return { latex: { default: '' }, thanks: { default: false } }
  },
  parseHTML() {
    return [{ tag: 'span[data-footnote]', getAttrs: (el) => ({ latex: (el as HTMLElement).dataset.footnote ?? '', thanks: (el as HTMLElement).hasAttribute('data-thanks') }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-footnote': node.attrs.latex, class: 'fn-mark', ...(node.attrs.thanks ? { 'data-thanks': '' } : {}) })]
  },
  renderText: ({ node }) => `\\${node.attrs.thanks ? 'thanks' : 'footnote'}{${node.attrs.latex}}`,
  addNodeView() {
    return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
      let current = node
      const dom = document.createElement('sup')
      dom.className = 'fn-mark'
      dom.contentEditable = 'false'
      const paint = () => {
        dom.title = `Footnote: ${current.attrs.latex}\nClick to edit`
        dom.dataset.footnote = current.attrs.latex
        if (current.attrs.thanks) dom.dataset.thanks = ''
        else delete dom.dataset.thanks
      }
      paint()
      const open = () =>
        editNote(dom, current.attrs.latex, (v) => {
          const pos = getPos()
          if (v === null || typeof pos !== 'number') return
          if (!v.trim()) editor.view.dispatch(editor.state.tr.delete(pos, pos + current.nodeSize))
          else if (v !== current.attrs.latex) editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'latex', v.trim()))
        })
      dom.addEventListener('mousedown', (e) => e.preventDefault())
      dom.addEventListener('click', open)
      if (!node.attrs.latex) setTimeout(open, 0)
      return {
        dom,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          paint()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        ignoreMutation: () => true,
      }
    }
  },
})
