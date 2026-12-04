import { Extension, type Editor, type Range } from '@tiptap/core'
import Suggestion from '@tiptap/suggestion'
import { PluginKey } from '@tiptap/pm/state'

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

export function slashItems(pickImage: () => void, includeFile: () => void): SlashItem[] {
  return [
    { title: 'Text', hint: 'Plain paragraph', keywords: 'paragraph normal body', icon: '¶', run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
    { title: 'Title', hint: 'Document title', keywords: 'title maketitle', icon: 'T', run: (e, r) => e.chain().focus().deleteRange(r).setNode('title').run() },
    { title: 'Section', hint: '\\section  ·  # ', keywords: 'heading h1 section', icon: 'H1', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 1 }).run() },
    { title: 'Subsection', hint: '\\subsection  ·  ## ', keywords: 'heading h2 subsection', icon: 'H2', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 2 }).run() },
    { title: 'Subsubsection', hint: '\\subsubsection  ·  ### ', keywords: 'heading h3 subsubsection', icon: 'H3', run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 3 }).run() },
    { title: 'Inline math', hint: '$  ·  Ctrl+M', keywords: 'math formula inline dollar', icon: 'x²', run: (e, r) => e.chain().focus().deleteRange(r).insertInlineMath().run() },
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
    { title: 'Environment…', hint: '\\begin{…} with editable content', keywords: 'environment begin env custom remark example lemma', icon: '{ }', run: (e, r) => { const env = window.prompt('Environment name (e.g. lemma, remark, example)', 'lemma'); if (env) insertEnv(e, r, env.trim()) } },
    { title: 'Raw LaTeX', hint: 'any LaTeX, kept as written (TikZ…)', keywords: 'raw latex code tikz custom command package', icon: 'TeX', run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: 'rawBlock', attrs: { latex: '' } }).run() },
    { title: 'Reference / citation', hint: '\\ref{…}, \\cite{…}, \\label{…}', keywords: 'ref reference cite citation label eqref', icon: '→', run: (e, r) => { const v = window.prompt('LaTeX command', '\\ref{}'); if (v) e.chain().focus().deleteRange(r).insertContent({ type: 'rawInline', attrs: { latex: v.trim() } }).run() } },
    { title: 'Vertical space', hint: '\\vspace{…}  ·  drag to resize', keywords: 'vspace vertical space gap skip bigskip medskip vfill spacing', icon: '↕', run: (e, r) => { const v = window.prompt('Space, e.g. 1cm, 2em, 12pt, \\baselineskip, \\bigskip, \\vfill', '1em'); if (v === null) return; const t = v.trim() || '1em'; const named = /^\\?(bigskip|medskip|smallskip|vfill)$/.exec(t); e.chain().focus().deleteRange(r).insertContent({ type: 'vspace', attrs: named ? { cmd: named[1], amount: '1em' } : { cmd: 'vspace', amount: /^\d*\.?\d+$/.test(t) ? `${t}em` : t } }).run() } },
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
          char: '/',
          startOfLine: false,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from)
            return !$from.parent.type.spec.code
          },
          items: ({ query }) => {
            const q = query.toLowerCase().trim()
            if (!q) return all
            return all.filter((i) => i.title.toLowerCase().includes(q) || i.keywords.includes(q))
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
