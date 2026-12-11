import { Extension, type Editor, type Range } from '@tiptap/core'
import Suggestion from '@tiptap/suggestion'
import { PluginKey } from '@tiptap/pm/state'
import { openPopover, caretRect, refocus, type Suggestion as PopItem } from './popover'
import { citeSuggestions, labelSuggestions, type LabelInfo } from './refs'
import { insertMathTemplate } from './math'

export interface SlashItem {
  title: string
  hint: string
  keywords: string
  icon: string
  run: (editor: Editor, range: Range) => void
}

function insertEnv(e: Editor, r: Range, env: string) {
  e.chain().focus().deleteRange(r).insertContent({ type: 'envBlock', attrs: { env, args: '' }, content: [{ type: 'paragraph' }] }).run()
}

/** removes the typed slash command, then asks for a value in a popover at the caret */
function askAtCaret(
  e: Editor,
  r: Range,
  o: { title: string; placeholder: string; value?: string; suggestions?: () => PopItem[]; list?: boolean },
  done: (v: string, picked: PopItem | undefined, at: number) => void,
) {
  e.chain().deleteRange(r).run()
  const at = r.from
  openPopover({
    ...o,
    anchor: caretRect(e.view, at),
    onSubmit: (v, picked) => {
      refocus(e.view)
      if (v) done(v, picked, at)
    },
    onCancel: () => refocus(e.view),
  })
}

function insertRaw(e: Editor, at: number, latex: string) {
  e.chain().focus().insertContentAt(at, { type: 'rawInline', attrs: { latex } }).run()
}

export function slashItems(pickImage: () => void, includeFile: () => void): SlashItem[] {
  return [
    { title: 'Text', hint: 'Plain paragraph', keywords: 'paragraph normal body', icon: '¶', run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
    { title: 'Title', hint: 'Document title', keywords: 'title maketitle', icon: 'T', run: (e, r) => e.chain().focus().deleteRange(r).setNode('title').run() },
    { title: 'Section', hint: '\\section  ·  # ', keywords: 'heading h1 section', icon: 'H1', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 1 }).run() },
    { title: 'Subsection', hint: '\\subsection  ·  ## ', keywords: 'heading h2 subsection', icon: 'H2', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 2 }).run() },
    { title: 'Subsubsection', hint: '\\subsubsection  ·  ### ', keywords: 'heading h3 subsubsection', icon: 'H3', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 3 }).run() },
    { title: 'Inline math', hint: '$  ·  Ctrl+M', keywords: 'math formula inline dollar', icon: 'x²', run: (e, r) => e.chain().focus().deleteRange(r).insertInlineMath().run() },
    { title: 'Root', hint: 'cube, nth  ·  sqrt, cbrt, nroot in math', keywords: 'math root sqrt square cube nth radical', icon: '√', run: (e, r) => { e.chain().focus().deleteRange(r).run(); insertMathTemplate(e, '\\sqrt[#?]{#@}') } },
    { title: 'Equation', hint: '$$  ·  Ctrl+Shift+M', keywords: 'math display equation formula block', icon: '∑', run: (e, r) => e.chain().focus().deleteRange(r).insertDisplayMath().run() },
    { title: 'Numbered equation', hint: 'equation env  ·  Ctrl+Shift+E', keywords: 'math equation numbered', icon: '(1)', run: (e, r) => e.chain().focus().deleteRange(r).insertDisplayMath('', true).run() },
    { title: 'Bullet list', hint: 'itemize  ·  - ', keywords: 'itemize bullet list unordered', icon: '•', run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
    { title: 'Numbered list', hint: 'enumerate  ·  1. ', keywords: 'enumerate ordered numbered list', icon: '1.', run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
    { title: 'Image', hint: 'or drag & drop / paste', keywords: 'image picture figure graphic photo', icon: '▣', run: (e, r) => { e.chain().focus().deleteRange(r).run(); pickImage() } },
    { title: 'Table', hint: 'tabular', keywords: 'table tabular grid', icon: '▦', run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { title: 'Quote', hint: 'quote  ·  > ', keywords: 'quote blockquote', icon: '❝', run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
    { title: 'Code', hint: 'verbatim  ·  ```', keywords: 'code verbatim listing', icon: '</>', run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
    { title: 'Divider', hint: 'horizontal rule  ·  ---', keywords: 'rule divider line hr', icon: '—', run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
    { title: 'Include sub-file', hint: '\\input{…}  ·  multi-file projects', keywords: 'input include subfile chapter file', icon: '⎘', run: (e, r) => { e.chain().focus().deleteRange(r).run(); includeFile() } },
    { title: 'Theorem', hint: 'theorem environment (amsthm)', keywords: 'theorem lemma proposition corollary env', icon: 'Th', run: (e, r) => insertEnv(e, r, 'theorem') },
    { title: 'Definition', hint: 'definition environment', keywords: 'definition defn env', icon: 'Df', run: (e, r) => insertEnv(e, r, 'definition') },
    { title: 'Proof', hint: 'proof environment, ends with ∎', keywords: 'proof qed env', icon: '∎', run: (e, r) => insertEnv(e, r, 'proof') },
    { title: 'Environment…', hint: '\\begin{…} with editable content', keywords: 'environment begin env custom remark example lemma', icon: '{ }', run: (e, r) => askAtCaret(e, r, { title: 'Environment name', placeholder: 'lemma, remark, example…', value: 'lemma' }, (v, _p, at) => insertEnv(e, { from: at, to: at }, v.trim())) },
    { title: 'Raw LaTeX', hint: 'any LaTeX, kept as written (TikZ…)', keywords: 'raw latex code tikz custom command package', icon: 'TeX', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'rawBlock', attrs: { latex: '' } }).run() },
    { title: 'Citation', hint: '\\cite{…}  ·  keys from .bib files', keywords: 'cite citation bibliography bib bibitem', icon: '[1]', run: (e, r) => askAtCaret(e, r, { title: 'Citation keys (comma-separated)', placeholder: 'key1, key2', suggestions: citeSuggestions, list: true }, (v, _p, at) => insertRaw(e, at, `\\cite{${v}}`)) },
    { title: 'Reference', hint: '\\ref{…}, \\eqref{…}  ·  to a label', keywords: 'ref reference eqref cross-reference label link', icon: '→', run: (e, r) => askAtCaret(e, r, { title: 'Reference to label', placeholder: 'label name', suggestions: labelSuggestions }, (v, p, at) => insertRaw(e, at, `\\${(p as PopItem<LabelInfo> | undefined)?.data?.kind === 'equation' ? 'eqref' : 'ref'}{${v}}`)) },
    { title: 'Label', hint: '\\label{…}  ·  target for references', keywords: 'label anchor target', icon: '#', run: (e, r) => askAtCaret(e, r, { title: 'Label name', placeholder: 'sec:intro' }, (v, _p, at) => insertRaw(e, at, `\\label{${v}}`)) },
    { title: 'Vertical space', hint: '\\vspace{…}  ·  drag to resize', keywords: 'vspace vertical space gap skip bigskip medskip vfill spacing', icon: '↕', run: (e, r) => askAtCaret(e, r, { title: 'Space', placeholder: '1cm, 2em, 12pt, \\bigskip, \\vfill', value: '1em' }, (v, _p, at) => { const t = v.trim() || '1em'; const named = /^\\?(bigskip|medskip|smallskip|vfill)$/.exec(t); e.chain().focus().insertContentAt(at, { type: 'vspace', attrs: named ? { cmd: named[1], amount: '1em' } : { cmd: 'vspace', amount: /^\d*\.?\d+$/.test(t) ? `${t}em` : t } }).run() }) },
    { title: 'Page break', hint: '\\newpage  ·  Ctrl+Enter', keywords: 'page break newpage', icon: '⤓', run: (e, r) => e.chain().focus().deleteRange(r).insertPageBreak().run() },
  ]
}

export function SlashCommands(pickImage: () => void, includeFile: () => void) {
  const all = slashItems(pickImage, includeFile)
  return Extension.create({
    name: 'slashCommands',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem>({
          editor: this.editor,
          pluginKey: new PluginKey('slash'),
          // a backslash, as LaTeX commands (and MathLive's symbols in formulas) begin
          char: '\\',
          startOfLine: false,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from)
            return !$from.parent.type.spec.code
          },
          items: ({ query }) => {
            const q = query.toLowerCase().trim()
            if (!q) return all
            const rank = (i: SlashItem) => (i.title.toLowerCase().startsWith(q) ? 0 : i.title.toLowerCase().includes(q) ? 1 : 2)
            return all.filter((i) => i.title.toLowerCase().includes(q) || i.keywords.includes(q)).sort((a, b) => rank(a) - rank(b))
          },
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            let el: HTMLDivElement | null = null
            let items: SlashItem[] = []
            let index = 0
            let command: ((item: SlashItem) => void) | null = null

            const draw = () => {
              if (!el) return
              el.innerHTML = ''
              if (!items.length) {
                const empty = document.createElement('div')
                empty.className = 'slash-empty'
                empty.textContent = 'No matching blocks'
                el.append(empty)
                return
              }
              items.forEach((item, i) => {
                const row = document.createElement('button')
                row.className = 'slash-item' + (i === index ? ' active' : '')
                row.innerHTML = `<span class="slash-icon"></span><span class="slash-text"><span class="slash-title"></span><span class="slash-hint"></span></span>`
                row.querySelector('.slash-icon')!.textContent = item.icon
                row.querySelector('.slash-title')!.textContent = item.title
                row.querySelector('.slash-hint')!.textContent = item.hint
                row.addEventListener('mousedown', (e) => {
                  e.preventDefault()
                  command?.(item)
                })
                el!.append(row)
              })
              el.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
            }
            const place = (rect: DOMRect | null | undefined) => {
              if (!el || !rect) return
              const h = el.offsetHeight || 300
              const below = rect.bottom + 6 + h < window.innerHeight
              el.style.left = `${Math.min(rect.left, window.innerWidth - 300)}px`
              el.style.top = below ? `${rect.bottom + 6}px` : `${Math.max(8, rect.top - h - 6)}px`
            }
            return {
              onStart: (props) => {
                el = document.createElement('div')
                el.className = 'slash-menu'
                document.body.append(el)
                items = props.items
                index = 0
                command = props.command
                draw()
                place(props.clientRect?.())
              },
              onUpdate: (props) => {
                items = props.items
                index = 0
                command = props.command
                draw()
                place(props.clientRect?.())
              },
              onKeyDown: ({ event }) => {
                if (event.key === 'ArrowDown') {
                  index = (index + 1) % Math.max(1, items.length)
                  draw()
                  return true
                }
                if (event.key === 'ArrowUp') {
                  index = (index - 1 + items.length) % Math.max(1, items.length)
                  draw()
                  return true
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  if (items[index]) command?.(items[index])
                  return true
                }
                if (event.key === 'Escape') {
                  el?.remove()
                  el = null
                  return true
                }
                return false
              },
              onExit: () => {
                el?.remove()
                el = null
              },
            }
          },
        }),
      ]
    },
  })
}
