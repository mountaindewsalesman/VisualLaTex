/* Selecting with the mouse, everywhere on the page, the way a word processor does.

   The browser's own selection only works where the press lands on text: a press on a formula focuses
   its math field, one in a table cell's padding, the space beside a table, a page margin or the gap
   between pages does nothing useful, and a drag that leaves a table stays a selection of its cells.
   So the editor handles the press itself: every point of the page maps to a position in the document
   (the nearest one, at the side of the point), and a drag selects from where it started to where the
   pointer is:
   - in one table, from one cell to another: those cells (a rectangle, as prosemirror-tables draws it);
   - across a table's edge: the whole table and the text beyond it;
   - over a formula, a picture or any other atom: the atom whole.
   A press on a formula that does not move is a click: it opens the formula with the caret there.
   Double and triple presses select words and paragraphs, and dragging after them extends by words and
   paragraphs; Shift extends the selection. Near the top or bottom of the view, a drag scrolls.

   Left to others: presses inside a formula being edited (MathLive selects in it), in other editable
   fields (captions, code), on buttons and handles, and on a selection (dragging it moves the text). */

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, NodeSelection, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { CellSelection, cellAround } from '@tiptap/pm/tables'
import { mathEditors } from './math'

const MATH = '.math-inline, .math-display'
/** presses these keep: the editor does not take them */
const OWN = 'input, textarea, select, button, [contenteditable="true"]:not(.ProseMirror):not(math-field), .resize-handle, .eq-grip, .vspace-grip, .figure-tools, .code-wrap'
const DRAG = 4

type Unit = 'char' | 'word' | 'para'
/** where a press or the pointer is in the document */
type Hit = { pos: number; atom: { pos: number; node: PMNode } | null }

function hitAt(view: EditorView, x: number, y: number): Hit | null {
  const r = view.dom.getBoundingClientRect()
  // a point in a margin or beside the text column is taken at the column's edge, at the same height
  const cx = Math.min(Math.max(x, r.left + 1), r.right - 1)
  const cy = Math.min(Math.max(y, r.top + 1), r.bottom - 1)
  const h = view.posAtCoords({ left: cx, top: cy })
  if (!h) return null
  const { doc } = view.state
  if (h.inside >= 0) {
    const n = doc.nodeAt(h.inside)
    if (n && n.isAtom && !n.isText) return { pos: h.pos, atom: { pos: h.inside, node: n } }
  }
  // a formula's element under the point (its parts, a display's whole width)
  const el = document.elementFromPoint(cx, cy)?.closest(MATH)
  if (el && view.dom.contains(el)) {
    const at = view.posAtDOM(el, 0)
    for (const p of [at - 1, at]) {
      const n = p >= 0 ? doc.nodeAt(p) : null
      if (n && (n.type.name === 'mathInline' || n.type.name === 'mathDisplay')) return { pos: h.pos, atom: { pos: p, node: n } }
    }
  }
  return { pos: h.pos, atom: null }
}

/** the table cell a position is in */
function cellOf($p: ResolvedPos): ResolvedPos | null {
  try {
    return cellAround($p)
  } catch {
    return null
  }
}

/** the table (its position) around a cell */
function tableOf($cell: ResolvedPos): { pos: number; node: PMNode } | null {
  for (let d = $cell.depth; d > 0; d--) {
    const n = $cell.node(d)
    if (n.type.spec.tableRole === 'table') return { pos: $cell.before(d), node: n }
  }
  return null
}

/** the word, or the paragraph, around a position: [from, to] */
function unitAround(state: EditorState, pos: number, unit: Unit): [number, number] {
  const $p = state.doc.resolve(pos)
  if (unit === 'char' || !$p.parent.isTextblock) return [pos, pos]
  const start = $p.start()
  if (unit === 'para') return [start, $p.end()]
  const text = $p.parent.textBetween(0, $p.parent.content.size, undefined, '￼')
  const at = $p.parentOffset
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_'’]/u.test(c)
  let a = at
  let b = at
  if (isWord(text[at]) || isWord(text[at - 1])) {
    while (a > 0 && isWord(text[a - 1])) a--
    while (b < text.length && isWord(text[b])) b++
  } else if (text[at] && text[at] !== ' ') b = at + 1
  return [start + a, start + b]
}

/** a valid selection from `anchor` to `head`, by the rules for tables above */
function selectionBetween(state: EditorState, anchor: number, head: number): Selection {
  const { doc } = state
  const $a = doc.resolve(anchor)
  const $h = doc.resolve(head)
  const ca = cellOf($a)
  const ch = cellOf($h)
  const ta = ca && tableOf(ca)
  const th = ch && tableOf(ch)
  if (ca && ch && ta && th && ta.pos === th.pos) {
    if (ca.pos === ch.pos) return TextSelection.between($a, $h)
    return new CellSelection(ca, ch)
  }
  const forward = head >= anchor
  // a table at an end of the selection is in it whole
  if (ta) anchor = forward ? ta.pos + 1 : ta.pos + ta.node.nodeSize - 1
  if (th) head = forward ? th.pos + th.node.nodeSize - 1 : th.pos + 1
  // an end beside a block (a display formula, a figure, a rule) goes to the text beyond it, so the
  // block is in the selection: a text selection's ends are in text
  const textPos = (pos: number, dir: -1 | 1) => {
    const $p = doc.resolve(pos)
    if ($p.parent.inlineContent) return $p
    return Selection.findFrom($p, dir, true)?.$head ?? Selection.findFrom($p, -dir as -1 | 1, true)?.$head ?? $p
  }
  return TextSelection.between(textPos(anchor, forward ? -1 : 1), textPos(head, forward ? 1 : -1))
}

const atomsKey = new PluginKey('selectedAtoms')

export const PointerSelection = Extension.create({
  name: 'pointerSelection',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: atomsKey,
        props: {
          // atoms inside a selected range are drawn selected (the browser draws no selection over them)
          decorations(state) {
            const { selection, doc } = state
            if (selection.empty || selection instanceof NodeSelection || selection instanceof CellSelection) return null
            const decos: Decoration[] = []
            doc.nodesBetween(selection.from, selection.to, (n, pos) => {
              if (n.isAtom && !n.isText && pos >= selection.from && pos + n.nodeSize <= selection.to) decos.push(Decoration.node(pos, pos + n.nodeSize, { class: 'in-selection' }))
            })
            return decos.length ? DecorationSet.create(doc, decos) : null
          },
        },
        view(view) {
          const scroller = view.dom.closest('#scroller') as HTMLElement | null
          const area = (view.dom.closest('#pages') as HTMLElement | null) ?? view.dom
          let drag: {
            x: number
            y: number
            moved: boolean
            unit: Unit
            /** the range the press selected (a word, a paragraph, a point) */
            from: number
            to: number
            /** a press on a formula or another atom: what a click does */
            atom: Hit['atom']
            mathEl: Element | null
            px: number
            py: number
          } | null = null
          let raf = 0

          const extendTo = (x: number, y: number) => {
            if (!drag) return
            const h = hitAt(view, x, y)
            if (!h) return
            const { state } = view
            let headPos = h.pos
            let anchorPos = drag.from
            let headFrom = h.pos
            let headTo = h.pos
            if (h.atom) {
              headFrom = h.atom.pos
              headTo = h.atom.pos + h.atom.node.nodeSize
            } else if (drag.unit !== 'char') [headFrom, headTo] = unitAround(state, h.pos, drag.unit)
            // the press's range stays selected; the selection grows to the unit under the pointer
            if (headTo <= drag.from) {
              anchorPos = drag.to
              headPos = headFrom
            } else {
              anchorPos = drag.from
              headPos = headTo > drag.to ? headTo : Math.max(headFrom, drag.to)
              if (headTo <= drag.to && headFrom >= drag.from) headPos = drag.to
            }
            const sel = selectionBetween(state, anchorPos, headPos)
            if (!sel.eq(state.selection)) view.dispatch(state.tr.setSelection(sel).setMeta('pointer', true))
          }

          // a drag near the top or bottom of the view scrolls it, faster the nearer the edge
          const autoscroll = () => {
            raf = 0
            if (!drag || !scroller) return
            const r = scroller.getBoundingClientRect()
            const edge = 36
            const dy = drag.py < r.top + edge ? drag.py - (r.top + edge) : drag.py > r.bottom - edge ? drag.py - (r.bottom - edge) : 0
            if (!dy) return
            scroller.scrollTop += Math.max(-40, Math.min(40, dy / 2))
            extendTo(drag.px, Math.min(Math.max(drag.py, r.top + 2), r.bottom - 2))
            raf = requestAnimationFrame(autoscroll)
          }

          const onMove = (e: MouseEvent) => {
            if (!drag) return
            drag.px = e.clientX
            drag.py = e.clientY
            if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG) return
            if (!drag.moved) {
              drag.moved = true
              // a drag from a formula or an atom selects it whole, from the side away from the pointer
              if (drag.atom) {
                drag.from = drag.atom.pos
                drag.to = drag.atom.pos + drag.atom.node.nodeSize
              }
              view.focus()
            }
            extendTo(e.clientX, e.clientY)
            if (!raf) raf = requestAnimationFrame(autoscroll)
          }

          const onUp = (e: MouseEvent) => {
            document.removeEventListener('pointermove', onMove, true)
            document.removeEventListener('pointerup', onUp, true)
            if (raf) cancelAnimationFrame(raf)
            raf = 0
            const d = drag
            drag = null
            if (!d || d.moved) return
            // a click
            if (d.mathEl && view.editable) {
              mathEditors.get(d.mathEl)?.(e.clientX, e.clientY)
              return
            }
            if (d.atom) {
              const sel = NodeSelection.create(view.state.doc, d.atom.pos)
              view.dispatch(view.state.tr.setSelection(sel))
            }
          }

          // presses are taken at pointerdown: a formula's field cancels it, and then no mousedown follows.
          // pointer events carry no click count, so it is counted here as the browser would
          let last = { t: 0, x: 0, y: 0, n: 0 }
          const onDown = (e: PointerEvent) => {
            if (e.pointerType === 'touch' || !e.isPrimary) return
            if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return
            const near = e.timeStamp - last.t < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5
            last = { t: e.timeStamp, x: e.clientX, y: e.clientY, n: near ? last.n + 1 : 1 }
            const clicks = last.n
            const t = e.target as HTMLElement | null
            if (!t || !area.contains(t) && t !== scroller) return
            if (t.closest(OWN)) return
            // a formula being edited selects in itself
            const mathEl = t.closest(MATH)
            if (mathEl?.classList.contains('editing') && mathEl.contains(document.activeElement)) return
            const h = hitAt(view, e.clientX, e.clientY)
            if (!h) return
            const { state } = view
            const sel = state.selection
            // a press on the selection: dragging it moves the text (ProseMirror's drag and drop)
            if (!e.shiftKey && clicks === 1 && !h.atom && sel instanceof TextSelection && !sel.empty && h.pos > sel.from && h.pos < sel.to) return
            e.preventDefault()
            e.stopPropagation()
            const unit: Unit = clicks >= 3 ? 'para' : clicks === 2 ? 'word' : 'char'
            let [from, to] = h.atom && unit === 'char' ? [h.pos, h.pos] : unitAround(state, h.pos, unit)
            if (e.shiftKey) {
              // extend the selection there is
              const anchor = sel instanceof CellSelection ? sel.$anchorCell.pos + 1 : sel.anchor
              from = to = anchor
            }
            drag = { x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, moved: false, unit, from, to, atom: h.atom, mathEl: unit === 'char' && !e.shiftKey ? mathEl : null }
            document.addEventListener('pointermove', onMove, true)
            document.addEventListener('pointerup', onUp, true)
            // a press on a formula waits: a click opens it, a drag selects it
            if (drag.mathEl) return
            view.focus()
            if (e.shiftKey) extendTo(e.clientX, e.clientY)
            // pictures, rules, footnote marks: the atom is selected (a drag then takes it whole)
            else if (h.atom && unit === 'char') view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, h.atom.pos)))
            else view.dispatch(state.tr.setSelection(selectionBetween(state, from, to)).setMeta('pointer', true))
          }

          scroller?.addEventListener('pointerdown', onDown, true)
          // the mousedown that follows a handled press is ProseMirror's no more
          const swallow = (e: MouseEvent) => { if (drag) { e.preventDefault(); e.stopPropagation() } }
          scroller?.addEventListener('mousedown', swallow, true)
          return {
            destroy() {
              scroller?.removeEventListener('pointerdown', onDown, true)
              scroller?.removeEventListener('mousedown', swallow, true)
              document.removeEventListener('pointermove', onMove, true)
              document.removeEventListener('pointerup', onUp, true)
            },
          }
        },
      }),
    ]
  },
})
