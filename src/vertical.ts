import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/* Up and down arrows, done by coordinates as a word processor does: the caret goes to the line above
   or below at the same x (the "goal column", kept across consecutive presses).

   Chrome's own vertical caret motion gets lost in this layout: the line breaker's justification boxes,
   the page-gap widgets and absolutely placed floats send it to unrelated places, often the very start
   of the document, and the view scrolls there. */

const key = new PluginKey('vertical')

function scroller(view: EditorView): HTMLElement | null {
  return view.dom.closest('#scroller') as HTMLElement | null
}

/** the nearest text position on another line, `dir` -1 up or 1 down, at x = goal */
function lineTarget(view: EditorView, head: number, dir: -1 | 1, goal: number): number | null {
  const c = view.coordsAtPos(head, dir)
  const sc = scroller(view)
  const saved = sc?.scrollTop ?? 0
  try {
    return search(view, head, dir, goal, sc, c)
  } finally {
    // the search may have scrolled to see the next line; scrollIntoView then scrolls as little as needed
    if (sc) sc.scrollTop = saved
  }
}

function search(view: EditorView, head: number, dir: -1 | 1, goal: number, sc: HTMLElement | null, c: { top: number; bottom: number }): number | null {
  // the search sees only the visible part: bring the caret's neighbourhood into view first, if it is not
  if (sc) {
    const r = sc.getBoundingClientRect()
    const need = 400
    if (dir < 0 && c.top - need < r.top) sc.scrollTop -= r.top + need - c.top
    if (dir > 0 && c.bottom + need > r.bottom) sc.scrollTop += c.bottom + need - r.bottom
  }
  const c2 = view.coordsAtPos(head, dir)
  const mid2 = (c2.top + c2.bottom) / 2
  const r = (sc ?? document.documentElement).getBoundingClientRect()
  const ed = view.dom.getBoundingClientRect()
  const x = Math.min(Math.max(goal, ed.left + 1), ed.right - 1)
  const lineH = Math.max(4, c2.bottom - c2.top)
  for (let y = dir < 0 ? c2.top - 1 : c2.bottom + 1; dir < 0 ? y > Math.max(r.top, 0) : y < Math.min(r.bottom, window.innerHeight); y += dir * 2) {
    const hit = view.posAtCoords({ left: x, top: y })
    if (!hit) continue
    let p: number
    try {
      p = TextSelection.near(view.state.doc.resolve(hit.pos), dir).head
    } catch {
      continue
    }
    if (p === head) continue
    const pc = view.coordsAtPos(p, dir)
    const pm = (pc.top + pc.bottom) / 2
    // a different line, in the right direction
    if (dir < 0 ? pm < mid2 - lineH / 2 : pm > mid2 + lineH / 2) return p
  }
  return null
}

export const VerticalMotion = Extension.create({
  name: 'verticalMotion',
  addProseMirrorPlugins() {
    let goal: number | null = null
    let goalHead = -1
    return [
      new Plugin({
        key,
        props: {
          handleKeyDown(view, e) {
            if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || e.metaKey || e.altKey) return false
            const sel = view.state.selection
            if (!(sel instanceof TextSelection) || !sel.$head.parent.isTextblock) return false
            const dir = e.key === 'ArrowUp' ? -1 : 1
            // leaving the first or last line of the document: let ProseMirror and the browser handle it
            if (view.endOfTextblock(dir < 0 ? 'up' : 'down')) {
              const $h = sel.$head
              const edge = dir < 0 ? TextSelection.atStart(view.state.doc).from : TextSelection.atEnd(view.state.doc).to
              const blockEdge = dir < 0 ? $h.start() : $h.end()
              if (blockEdge === edge || (dir < 0 ? $h.start() <= edge + 1 : $h.end() >= edge - 1)) return false
            }
            if (goal === null || goalHead !== sel.head) goal = view.coordsAtPos(sel.head).left
            const target = lineTarget(view, sel.head, dir, goal)
            if (target === null) return false
            // a block atom in between (display math, a figure…) has its own arrow handling
            let atom = false
            view.state.doc.nodesBetween(Math.min(target, sel.head), Math.max(target, sel.head), (n) => {
              if (n.isBlock && n.isAtom) atom = true
              return !atom
            })
            if (atom) return false
            const next = e.shiftKey ? TextSelection.create(view.state.doc, sel.anchor, target) : TextSelection.create(view.state.doc, target)
            view.dispatch(view.state.tr.setSelection(next).scrollIntoView())
            goalHead = view.state.selection.head
            e.preventDefault()
            return true
          },
        },
      }),
    ]
  },
})
