/* The editor's layout engine: when the document changes, one pass sets it like TeX, then shows the caret.

   Layout is done by several passes, in order: line breaking (texbreak), then pagination (pages). Each
   reads the rendered document and, when its result differs from what is shown, dispatches decorations.
   They run together here, in order, in one animation frame and before it is painted; a pass's own
   dispatch does not schedule another frame. A pass must give the same result when run again on its own
   output (pagination measures exact, unrounded positions for that reason), or the page would never settle. So the page is never painted half laid out (lines
   broken but not yet paginated, or a paragraph moved but not yet broken).

   Scrolling has one owner, too. ProseMirror's scrollIntoView, the math fields' own scrolling and
   focusing all ask for the caret to be shown; that is done once the layout is final, scrolling the page
   view (and nothing else) as little as needed. Scrolling before the layout pass would aim at where the
   caret is before the page is set, e.g. on a line that is about to move to the next page.

   Measuring is done with measure(): at 100 % zoom, and with the view's scroll position kept, whatever the
   measuring code does to the page (pagination takes the page breaks out to measure the text's natural
   flow) within that call. */

import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { unzoomed } from './zoom'

type Pass = { name: string; order: number; run: (view: EditorView) => boolean }

const passes: Pass[] = []
let theView: EditorView | null = null
let raf = 0
let running = false
let scroller: HTMLElement | null = null
/** where the view has to scroll to once the layout is done */
let scrollWanted: (() => DOMRect | null) | null = null
/** the size of the observed elements when the last pass ended: their resizing is the pass's own doing */
const sizes = new Map<Element, string>()

/** a layout pass; `run` returns whether it changed anything */
export function registerPass(name: string, order: number, run: (view: EditorView) => boolean) {
  const old = passes.findIndex((p) => p.name === name)
  if (old >= 0) passes.splice(old, 1)
  passes.push({ name, order, run })
  passes.sort((a, b) => a.order - b.order)
}

export function setScroller(el: HTMLElement) {
  scroller = el
}

/** lays the document out again in the next frame (once, however often it is asked) */
export function scheduleLayout(view?: EditorView) {
  if (view) theView = view
  if (running || raf) return
  raf = requestAnimationFrame(flush)
}

/** lays the document out now, e.g. right before printing */
export function layoutNow(view?: EditorView) {
  if (view) theView = view
  if (raf) cancelAnimationFrame(raf)
  flush()
}

/** whether a layout pass is running (its own dispatches need no new pass) */
export function layoutRunning() {
  return running
}

function flush() {
  raf = 0
  const view = theView
  if (!view || view.isDestroyed) return
  running = true
  const t0 = performance.now()
  const ran: string[] = []
  try {
    measure(() => {
      // each pass works from what the passes before it set (pages from the lines), so one sweep in order
      // lays the document out; a pass depends on none after it
      for (const p of passes) {
        try {
          const t = performance.now()
          const did = p.run(view)
          ran.push(`${p.name}${did ? '*' : ''}:${Math.round(performance.now() - t)}`)
        } catch (e) {
          console.error(`layout pass ${p.name}`, e)
        }
      }
    })
  } finally {
    running = false
  }
  if (import.meta.env.DEV) ((window as unknown as { __layout: string[] }).__layout ??= []).push(`${Math.round(performance.now() - t0)} ${ran.join(' ')}`)
  // what the pass resized is its own doing
  for (const el of sizes.keys()) sizes.set(el, sizeOf(el))
  showCaret()
}

const sizeOf = (el: Element) => {
  const h = el as HTMLElement
  return `${h.offsetWidth}x${h.offsetHeight}`
}

/*
 * Content that changes size on its own (a math field draws a new value, a picture loads, a font arrives)
 * is laid out again at once, in the resize observer's callback: the browser delivers it after layout and
 * before painting, and lays out again what the callback changes, so the frame painted has the new size
 * and the lines and pages that go with it. (Scheduled for the next frame instead, one frame would show
 * the grown formula with the old line breaks: the paragraph below jumps a line down and back.)
 */
const observed = new Map<Element, EditorView>()
const contentRO = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
  let view: EditorView | null = null
  for (const e of entries) {
    const el = e.target
    if (!observed.has(el) || sizes.get(el) === sizeOf(el)) continue
    sizes.set(el, sizeOf(el))
    view = observed.get(el)!
  }
  if (!view || view.isDestroyed) return
  theView = view
  if (running) return
  if (raf) cancelAnimationFrame(raf)
  flush()
})

/** lays the document out again when `el` changes size, except when the change was made by a pass */
export function observeSize(el: Element, view: EditorView): () => void {
  sizes.set(el, sizeOf(el))
  observed.set(el, view)
  contentRO?.observe(el)
  return () => {
    contentRO?.unobserve(el)
    observed.delete(el)
    sizes.delete(el)
  }
}

let depth = 0
/**
 * Runs `f`, which measures the layout: at 100 % zoom, the scroll position kept whatever `f` does to the
 * page in between (it must put back what it changes before returning).
 */
export function measure<T>(f: () => T): T {
  if (depth++ > 0 || !scroller) {
    try {
      return unzoomed(f)
    } finally {
      depth--
    }
  }
  const sc = scroller
  const top = sc.scrollTop
  const left = sc.scrollLeft
  try {
    return unzoomed(f)
  } finally {
    depth--
    if (sc.scrollTop !== top) sc.scrollTop = top
    if (sc.scrollLeft !== left) sc.scrollLeft = left
  }
}

/* ---------------------------------------------------------------------------------------- scrolling */

/** the caret on the screen: in the focused math field, else the editor's selection */
function caretRect(): DOMRect | null {
  const view = theView
  const a = document.activeElement as HTMLElement | null
  if (a?.tagName === 'MATH-FIELD') {
    const host = a.closest('.math-inline, .math-display') as HTMLElement | null
    // a formula broken across lines is edited in its parts: the caret is drawn in one of them
    const piece = host?.classList.contains('tex-split') ? [...host.querySelectorAll('.ml-piece-in')].map((p) => p.shadowRoot?.querySelector('.ML__caret')).find(Boolean) : null
    const caret = piece ?? a.shadowRoot?.querySelector('.ML__caret, .ML__selection')
    const r = caret?.getBoundingClientRect()
    if (r && (r.width || r.height)) return r
    const b = (host?.classList.contains('tex-split') ? host : a).getBoundingClientRect()
    return b.width || b.height ? b : null
  }
  if (!view || view.isDestroyed || !view.hasFocus()) return null
  try {
    const c = view.coordsAtPos(view.state.selection.head)
    // a position in a block that is not drawn (e.g. amsart's \\date, printed as a footnote) has no place
    if (!c.top && !c.bottom && !c.left) return null
    return new DOMRect(c.left, c.top, Math.max(1, c.right - c.left), c.bottom - c.top)
  } catch {
    return null
  }
}

/** asks for the caret (or `target`) to be scrolled into view once the layout is done */
export function requestScroll(target?: () => DOMRect | null) {
  scrollWanted = target ?? caretRect
  if (!running && !raf) raf = requestAnimationFrame(flush)
}

/** scrolls the page view as little as needed to show `r`, with some room around it */
export function scrollRectIntoView(r: DOMRect) {
  const sc = scroller
  if (!sc) return
  const b = sc.getBoundingClientRect()
  const room = Math.min(60, b.height / 6)
  if (r.height > b.height - 2 * room) {
    // taller than the view: its top
    if (r.top < b.top + room || r.top > b.bottom - room) sc.scrollTop += r.top - (b.top + room)
  } else if (r.top < b.top + room) sc.scrollTop -= b.top + room - r.top
  else if (r.bottom > b.bottom - room) sc.scrollTop += r.bottom - (b.bottom - room)
  const side = 24
  if (r.left < b.left + side) sc.scrollLeft -= b.left + side - r.left
  else if (r.right > b.right - side) sc.scrollLeft += r.right - (b.right - side)
}

function showCaret() {
  const want = scrollWanted
  scrollWanted = null
  const r = want?.()
  if (r) scrollRectIntoView(r)
}

/** ProseMirror's scrollIntoView goes through requestScroll */
export const LayoutEngine = Extension.create({
  name: 'layoutEngine',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleScrollToSelection: (view) => {
            theView = view
            requestScroll()
            return true
          },
        },
        view: (view) => {
          theView = view
          scheduleLayout(view)
          return {
            update: (v, prev) => {
              // a pass's own decorations need no new pass; the selection alone changes no layout
              if (!running && v.state.doc !== prev.doc) scheduleLayout(v)
            },
          }
        },
      }),
    ]
  },
})
