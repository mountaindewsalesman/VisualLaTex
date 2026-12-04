import { Node, Extension, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pageBreak: { insertPageBreak: () => ReturnType }
  }
}

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-page-break': '', class: 'page-break', contenteditable: 'false' })]
  },
  addCommands() {
    return {
      insertPageBreak:
        () =>
        ({ state, dispatch }) => {
          const { $from } = state.selection
          const { pageBreak, paragraph } = state.schema.nodes
          // Split the current paragraph at the caret if needed; the rest goes on the next page.
          let tr = state.tr
          let pos: number
          if ($from.depth === 0) {
            pos = $from.pos
          } else if ($from.parent.isTextblock && $from.depth === 1) {
            if ($from.parentOffset === 0) pos = $from.before()
            else if ($from.parentOffset === $from.parent.content.size) pos = $from.after()
            else {
              tr = tr.split($from.pos)
              pos = tr.doc.resolve(tr.mapping.map($from.pos)).before()
            }
          } else {
            pos = $from.after(1)
          }
          tr = tr.insert(pos, pageBreak.create())
          const afterBreak = pos + 1
          const next = tr.doc.resolve(afterBreak).nodeAfter
          if (!next || !next.isTextblock) tr = tr.insert(afterBreak, paragraph.create())
          tr = tr.setSelection(TextSelection.create(tr.doc, afterBreak + 1)).scrollIntoView()
          dispatch?.(tr)
          return true
        },
    }
  },
  addKeyboardShortcuts() {
    return { 'Mod-Enter': () => this.editor.commands.insertPageBreak() }
  },
})

export interface PageGeometry {
  width: number
  height: number
  margin: number
  gap: number
}

export const PAPER: Record<string, { width: number; height: number }> = {
  letter: { width: 816, height: 1056 },
  a4: { width: 794, height: 1123 },
}

interface Break {
  pos: number
  margin: number
}

const key = new PluginKey<DecorationSet>('pagination')

/**
 * Lays the document out on discrete sheets of paper. Every top-level block that
 * would cross the bottom margin of a page (or follows a manual page break) gets
 * a top margin pushing it onto the next sheet.
 */
export function createPagination(opts: {
  container: HTMLElement
  sheets: HTMLElement
  geometry: () => PageGeometry
}) {
  let scheduled = false
  let current: Break[] = []
  let pageCount = 0
  let theView: EditorView | null = null

  const renderSheets = (n: number, g: PageGeometry) => {
    const pitch = g.height + g.gap
    opts.container.style.height = `${n * pitch - g.gap}px`
    if (n === pageCount && opts.sheets.childElementCount === n) {
      return
    }
    pageCount = n
    opts.sheets.innerHTML = ''
    for (let i = 0; i < n; i++) {
      const s = document.createElement('div')
      s.className = 'sheet'
      s.style.top = `${i * pitch}px`
      s.style.height = `${g.height}px`
      const num = document.createElement('div')
      num.className = 'page-number'
      num.textContent = String(i + 1)
      s.append(num)
      opts.sheets.append(s)
    }
  }

  const layout = (view: EditorView) => {
    scheduled = false
    if (view.isDestroyed) return
    const g = opts.geometry()
    const pitch = g.height + g.gap
    const contentTop = (k: number) => k * pitch + g.margin
    const contentBottom = (k: number) => k * pitch + g.height - g.margin

    opts.container.classList.add('measuring')
    const items: { pos: number; top: number; bottom: number; manual: boolean; keepWithNext: boolean }[] = []
    view.state.doc.forEach((node, offset) => {
      const el = view.nodeDOM(offset) as HTMLElement | null
      if (!el || !(el instanceof HTMLElement)) return
      items.push({
        pos: offset,
        top: el.offsetTop,
        bottom: el.offsetTop + el.offsetHeight,
        manual: node.type.name === 'pageBreak',
        keepWithNext: node.type.name === 'heading' || node.type.name === 'title',
      })
    })
    opts.container.classList.remove('measuring')

    const breaks: Break[] = []
    let offset = 0
    let prevBottom = 0
    let forceNext = false
    let breakPage = 0
    let lastBottom = 0
    items.forEach((it, i) => {
      const top = it.top + offset
      let h = it.bottom - it.top
      // keep headings together with (the first lines of) what follows them
      const next = items[i + 1]
      if (it.keepWithNext && next && !next.manual) h = next.top - it.top + Math.min(next.bottom - next.top, 40)
      const k = Math.floor(top / pitch)
      let target: number | null = null
      if (forceNext) {
        target = contentTop(breakPage + 1)
        forceNext = false
      } else if (top < contentTop(k) - 0.5 && i > 0) {
        // landed in a top margin / gap after an oversized block
        target = contentTop(k)
      } else if (top > contentBottom(k)) {
        target = contentTop(k + 1)
      } else if (top + h > contentBottom(k) + 0.5 && top > contentTop(k) + 1 && !it.manual) {
        target = contentTop(k + 1)
      }
      if (target !== null && i > 0) {
        const margin = target - prevBottom - offset
        breaks.push({ pos: it.pos, margin: Math.round(margin * 10) / 10 })
        offset += target - top
      }
      if (it.manual) {
        forceNext = true
        breakPage = Math.floor((it.top + offset) / pitch)
      }
      prevBottom = it.bottom
      lastBottom = it.bottom + offset
    })

    let pages = Math.max(1, Math.floor(Math.max(0, lastBottom - 1) / pitch) + 1)
    if (forceNext) pages += 1 // trailing manual break
    renderSheets(pages, g)

    const same =
      breaks.length === current.length &&
      breaks.every((b, i) => b.pos === current[i].pos && Math.abs(b.margin - current[i].margin) < 0.6)
    if (!same) {
      current = breaks
      view.dispatch(view.state.tr.setMeta(key, breaks).setMeta('addToHistory', false))
    }
  }

  const schedule = (view: EditorView) => {
    theView = view
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => layout(view))
  }

  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set, _old, state) {
        const meta = tr.getMeta(key) as Break[] | undefined
        if (meta) {
          return DecorationSet.create(
            state.doc,
            meta
              .map((b) => {
                const node = state.doc.nodeAt(b.pos)
                if (!node) return null
                return Decoration.node(b.pos, b.pos + node.nodeSize, { class: 'pb', style: `--pb:${b.margin}px` })
              })
              .filter((d): d is Decoration => d !== null),
          )
        }
        return set.map(tr.mapping, tr.doc)
      },
    },
    props: {
      decorations(state) {
        return key.getState(state)
      },
    },
    view(view) {
      const ro = new ResizeObserver(() => schedule(view))
      ro.observe(view.dom)
      const onLoad = () => schedule(view)
      view.dom.addEventListener('load', onLoad, true)
      document.fonts?.ready.then(() => schedule(view))
      schedule(view)
      return {
        update: (v) => schedule(v),
        destroy: () => {
          ro.disconnect()
          view.dom.removeEventListener('load', onLoad, true)
        },
      }
    },
  })

  return {
    plugin,
    /** Synchronous relayout, e.g. right before printing. */
    relayout() {
      if (theView) {
        current = [] // force decorations to be re-sent
        pageCount = -1
        layout(theView)
      }
    },
  }
}

export function paginationExtension(p: ReturnType<typeof createPagination>) {
  return Extension.create({
    name: 'pagination',
    addProseMirrorPlugins() {
      return [p.plugin]
    },
  })
}
