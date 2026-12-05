import { Node, Extension, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { texJustify } from './texbreak'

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
  /** top margin (and the other sides when they are not given) */
  margin: number
  gap: number
  bottom?: number
  left?: number
  right?: number
  /** from the bottom of the text to the page number's baseline */
  footskip?: number
}

export const PAPER: Record<string, { width: number; height: number }> = {
  letter: { width: 816, height: 1056 },
  a4: { width: 794, height: 1123 },
}

interface Break {
  pos: number
  margin: number
  /** a break inside a paragraph: space before the line at pos, split at the paper edge */
  gap?: number
  fill?: number
  /** the next sheet's top margin: in print, the height of the piece pushed onto that sheet */
  top?: number
}

export interface Note {
  html: string
  /** printed number, or null for unnumbered notes such as amsart's date */
  num: number | null
  h: number
}

interface Item {
  pos: number
  node: PMNode
  el: HTMLElement
  top: number
  bottom: number
  manual: boolean
  keepWithNext: boolean
  notes: Note[]
}

/**
 * The document position where the visual line starting at clientTop begins, found by a
 * binary search over the paragraph's characters and inline atoms (works off-screen too).
 */
function lineStart(view: EditorView, el: HTMLElement, clientTop: number): number {
  type U = { node: globalThis.Node; off: number; atom?: HTMLElement }
  const units: U[] = []
  const walk = (n: globalThis.Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) for (let k = 0; k < (c.textContent ?? '').length; k++) units.push({ node: c, off: k })
      else if (c instanceof HTMLElement) {
        if (c.classList.contains('ProseMirror-separator') || c.classList.contains('ProseMirror-trailingBreak') || c.classList.contains('pgap') || c.classList.contains('tex-br')) continue
        if (c.contentEditable === 'false' || c.tagName === 'BR') units.push({ node: c, off: 0, atom: c })
        else walk(c)
      }
    }
  }
  walk(el)
  const r = document.createRange()
  const mid = (u: U) => {
    let b: DOMRect
    if (u.atom) b = u.atom.getBoundingClientRect()
    else {
      r.setStart(u.node, u.off)
      r.setEnd(u.node, u.off + 1)
      const rs = r.getClientRects()
      b = rs[rs.length - 1] ?? r.getBoundingClientRect()
    }
    // the middle of a character: its box is taller than the line spacing, so its bottom reaches into
    // the next line
    return (b.top + b.bottom) / 2 - 2
  }
  let lo = 0
  let hi = units.length
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (mid(units[m]) < clientTop) lo = m + 1
    else hi = m
  }
  // a line never starts with the space it broke at: the break goes after it, or the space
  // would print at the start of the next page's first line and push it down
  while (lo < units.length && !units[lo].atom && /\s/.test(units[lo].node.textContent![units[lo].off])) lo++
  const u = units[lo]
  if (!u) return -1
  try {
    if (u.atom) return view.posAtDOM(u.atom.parentNode!, Array.prototype.indexOf.call(u.atom.parentNode!.childNodes, u.atom))
    return view.posAtDOM(u.node, u.off)
  } catch {
    return -1
  }
}

/** visual lines of a block, in coordinates relative to the editor */
function lineBoxes(el: HTMLElement, root: HTMLElement) {
  const base = root.getBoundingClientRect()
  const r = document.createRange()
  // the boxes of the text and of atoms (math, footnote marks): a wrapper's box can span two lines
  // (texbreak's line-break widget does), which would merge them
  const all: DOMRect[] = []
  const walk = (n: globalThis.Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) {
        r.selectNodeContents(c)
        all.push(...r.getClientRects())
      } else if (c instanceof HTMLElement) {
        if (c.classList.contains('tex-br') || c.classList.contains('pgap')) continue
        if (c.contentEditable === 'false') all.push(...c.getClientRects())
        else walk(c)
      }
    }
  }
  walk(el)
  const rects = all.filter((x) => x.width > 0.5 && x.height > 0.5).sort((a, b) => a.top - b.top)
  const lines: { top: number; bottom: number; height: number; clientTop: number; clientLeft: number }[] = []
  // a text box is taller than the line spacing when lines are set close (it is the font's whole height):
  // boxes are on the same line when their middles are (inline math and atoms are centred on it too)
  let mid = -Infinity
  let half = 0
  for (const x of rects) {
    const last = lines[lines.length - 1]
    const m = (x.top + x.bottom) / 2
    if (last && Math.abs(m - mid) < Math.max(2, Math.min(half, x.height / 2))) {
      last.height = Math.max(last.height, x.bottom - last.clientTop)
      last.bottom = last.clientTop + last.height - base.top
      last.clientLeft = Math.min(last.clientLeft, x.left)
    } else {
      lines.push({ top: x.top - base.top, bottom: x.bottom - base.top, height: x.height, clientTop: x.top, clientLeft: x.left })
      mid = m
      half = x.height / 2
    }
  }
  return lines
}

let measureBox: HTMLElement | null = null
const noteHeights = new Map<string, number>()
/** measures footnote heights (cached) and returns the height of the rule and skip above them */
function measureNotes(notes: Note[], width: number): number {
  if (!measureBox) {
    measureBox = document.createElement('div')
    measureBox.className = 'footnotes fn-measure'
    measureBox.setAttribute('aria-hidden', 'true')
  }
  const host = document.getElementById('pages') ?? document.body
  if (measureBox.parentElement !== host) host.append(measureBox)
  measureBox.style.width = `${width}px`
  measureBox.innerHTML = ''
  const sep = measureBox.offsetHeight
  for (const n of notes) {
    const key = `${width}|${n.num}|${n.html}`
    let h = noteHeights.get(key)
    if (h === undefined) {
      measureBox.innerHTML = noteHtml(n)
      const fn = measureBox.firstElementChild as HTMLElement
      // the same breaks as the sheet will draw (not cached while fonts are loading: the widths would be off)
      const ok = texJustify(fn)
      h = fn.offsetHeight
      if (ok) noteHeights.set(key, h)
    }
    n.h = h
  }
  measureBox.innerHTML = ''
  return sep
}

/** the space inside a paragraph that carries its remaining lines to the next page */
/**
 * TeX puts less space above a display when the line before it ends short of
 * where the formula starts (\\abovedisplayshortskip); mark those displays.
 */
function markShortDisplays(container: HTMLElement) {
  for (const d of container.querySelectorAll<HTMLElement>('.ProseMirror > .math-display')) {
    const prev = d.previousElementSibling
    const mf = d.querySelector('math-field')
    let short = false
    if (prev?.tagName === 'P' && mf && prev.textContent?.trim()) {
      const r = document.createRange()
      r.selectNodeContents(prev)
      const rects = r.getClientRects()
      const last = rects[rects.length - 1]
      const em = parseFloat(getComputedStyle(prev).fontSize) || 16
      if (last) short = last.right + 2 * em < mf.getBoundingClientRect().left
    }
    d.classList.toggle('short-above', short)
  }
}

function pageGap(gap: number, fill: number, top: number) {
  const wrap = document.createElement('span')
  wrap.className = 'pgap'
  wrap.contentEditable = 'false'
  // two pieces so printing breaks the page between them rather than pushing both over
  // The first piece stops a little short of the paper's edge (if it crossed, printing would push
  // it onto the next sheet with the second). On screen the two add up to the gap. In print the
  // second, crossing the edge, moves to the top of the next sheet, so it is exactly that sheet's
  // top margin: the text then lands where it should however much the first fell short.
  const first = Math.max(0, Math.min(fill, gap) - 2)
  const a = document.createElement('span')
  a.style.height = `${first}px`
  const b = document.createElement('span')
  b.style.height = `${Math.max(0, gap - first)}px`
  b.style.setProperty('--print-h', `${top}px`)
  wrap.append(a, b)
  return wrap
}

export function noteHtml(n: Pick<Note, 'html' | 'num'>) {
  return `<div class="fn">${n.num !== null ? `<sup>${n.num}</sup>` : ''}${n.html}</div>`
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
  /** footnotes a top-level node puts on its page; counter numbers them in order */
  notes?: (node: PMNode, counter: { n: number }) => Note[]
  /** running heads from the second page on (amsart's headings): the centred text of even and odd pages */
  heads?: () => { even: string; odd: string } | null
}) {
  let scheduled = false
  let current: Break[] = []
  let pageCount = 0
  let sheetsKey = ''
  let headsKey = ''
  let theView: EditorView | null = null

  const renderSheets = (n: number, g: PageGeometry) => {
    const pitch = g.height + g.gap
    opts.container.style.height = `${n * pitch - g.gap}px`
    const gk = `${n}|${g.height}|${g.gap}|${g.bottom}|${g.footskip}`
    if (gk === sheetsKey && opts.sheets.childElementCount === n) {
      return
    }
    sheetsKey = gk
    pageCount = n
    notesKey = ''
    headsKey = ''
    opts.sheets.innerHTML = ''
    for (let i = 0; i < n; i++) {
      const s = document.createElement('div')
      s.className = 'sheet'
      s.style.top = `${i * pitch}px`
      s.style.height = `${g.height}px`
      const num = document.createElement('div')
      num.className = 'page-number'
      num.textContent = String(i + 1)
      if (g.footskip !== undefined) {
        // the number's baseline sits \footskip below the text
        num.style.bottom = 'auto'
        num.style.top = `calc(${g.height - (g.bottom ?? g.margin) + g.footskip}px - 0.93em)`
        num.style.lineHeight = '1.2'
      }
      s.append(num)
      opts.sheets.append(s)
    }
  }

  /** the head's baseline \\headsep (14pt) above the text, the page number at the outer margin */
  const renderHeads = (g: PageGeometry) => {
    const h = opts.heads?.() ?? null
    const k = `${JSON.stringify(h)}|${sheetsKey}`
    if (k === headsKey) return
    headsKey = k
    opts.sheets.querySelectorAll('.sheet > .running-head').forEach((e) => e.remove())
    const sheets = opts.sheets.children
    for (let i = 0; i < sheets.length; i++) {
      const num = sheets[i].querySelector<HTMLElement>('.page-number')
      if (num) num.hidden = !!h && i > 0
      if (!h || i === 0) continue
      const head = document.createElement('div')
      head.className = 'running-head'
      head.style.left = `${g.left ?? g.margin}px`
      head.style.right = `${g.right ?? g.margin}px`
      head.style.top = `calc(${g.margin - (14 * 96) / 72.27}px - 0.93em)`
      const even = (i + 1) % 2 === 0
      const n = document.createElement('span')
      n.className = even ? 'rh-left' : 'rh-right'
      n.textContent = String(i + 1)
      const c = document.createElement('span')
      c.className = 'rh-center'
      c.textContent = even ? h.even : h.odd
      head.append(n, c)
      sheets[i].append(head)
    }
    // the head's small size is often its own face: have it loaded before anything prints
    const first = opts.sheets.querySelector('.running-head')
    if (first && document.fonts) {
      const cs = getComputedStyle(first)
      document.fonts.load(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, first.textContent ?? '').catch(() => {})
    }
  }

  let notesKey = ''
  /** a footnote could not be set yet (fonts loading): draw them again at the next layout */
  let fontsPending = false
  /** notes go right under the page's last line (LaTeX's \\raggedbottom), where `ends` has it */
  const renderNotes = (pageNotes: Note[][], g: PageGeometry, ends: number[]) => {
    const k = JSON.stringify([pageNotes.map((ns) => ns?.map((n) => [n.num, n.html])), ends.map(Math.round), g.left ?? g.margin, g.right ?? g.margin])
    if (k === notesKey && opts.sheets.querySelector('.footnotes')) return
    notesKey = k
    fontsPending = false
    opts.sheets.querySelectorAll('.sheet > .footnotes').forEach((e) => e.remove())
    const sheets = opts.sheets.children
    pageNotes.forEach((ns, i) => {
      if (!ns?.length || !sheets[i]) return
      const box = document.createElement('div')
      box.className = 'footnotes'
      box.style.left = `${g.left ?? g.margin}px`
      box.style.right = `${g.right ?? g.margin}px`
      if (ends[i] !== undefined) box.style.top = `${ends[i]}px`
      else box.style.bottom = `${g.bottom ?? g.margin}px`
      box.innerHTML = ns.map(noteHtml).join('')
      sheets[i].append(box)
      for (const fn of Array.from(box.children)) if (!texJustify(fn as HTMLElement)) fontsPending = true
    })
    if (fontsPending) notesKey = ''
  }

  const layout = (view: EditorView) => {
    scheduled = false
    if (view.isDestroyed) return
    const g = opts.geometry()
    const pitch = g.height + g.gap
    const contentTop = (k: number) => k * pitch + g.margin
    const contentBottom = (k: number) => k * pitch + g.height - (g.bottom ?? g.margin)

    const counter = { n: 0 }
    opts.container.classList.add('measuring')
    markShortDisplays(opts.container)
    const items: Item[] = []
    view.state.doc.forEach((node, offset) => {
      const el = view.nodeDOM(offset) as HTMLElement | null
      if (!el || !(el instanceof HTMLElement)) return
      if (!el.getClientRects().length) {
        // hidden (e.g. amsart's date, printed as a footnote): only its notes count, on the block before
        const notes = opts.notes ? opts.notes(node, counter) : []
        if (notes.length && items.length) items[items.length - 1].notes.push(...notes)
        return
      }
      items.push({
        pos: offset,
        node,
        el,
        top: el.offsetTop,
        bottom: el.offsetTop + el.offsetHeight,
        manual: node.type.name === 'pageBreak',
        keepWithNext: node.type.name === 'heading' || node.type.name === 'title',
        notes: opts.notes ? opts.notes(node, counter) : [],
      })
    })
    const textWidth = (opts.container.querySelector('.ProseMirror') as HTMLElement | null)?.clientWidth ?? 624
    const sepH = measureNotes(items.flatMap((it) => it.notes), textWidth - (g.left ?? g.margin) - (g.right ?? g.margin))
    opts.container.classList.remove('measuring')

    const textBottom = (it: Item) => it.bottom
    const breaks: Break[] = []
    const fnUsed: number[] = []
    /** where the text of each page ends, from the top of its sheet */
    const ends: number[] = []
    const endAt = (y: number) => {
      const k = Math.max(0, Math.floor((y - 1) / pitch))
      ends[k] = Math.max(ends[k] ?? 0, y - k * pitch)
    }
    const lastPageEnds = () => {
      // the document's end (\\clearpage) fills the last page too
      const k = Math.max(0, Math.floor(Math.max(0, lastBottom - 1) / pitch))
      ends[k] = Infinity
    }
    const pageNotes: Note[][] = []
    const area = (k: number, extra: number) => {
      const h = (fnUsed[k] ?? 0) + extra
      return h > 0 ? h + sepH : 0
    }
    const limit = (k: number, extra = 0) => contentBottom(k) - area(k, extra)
    // a block's box ends a little below its last baseline (the line box under Latin Modern's hhea
    // metrics: (line-height - 1.417em) / 2 + 0.29em); TeX lets the last baseline reach \\textheight
    const pcs = getComputedStyle(view.dom)
    const fs = parseFloat(pcs.fontSize) || 16
    const lhPx = parseFloat(pcs.lineHeight) || fs * 1.2
    const lineDepth = Math.max(0, (lhPx - 1.417 * fs) / 2 + 0.29 * fs)
    let offset = 0
    let prevBottom = 0
    let forceNext = false
    let breakPage = 0
    let lastBottom = 0
    items.forEach((it, i) => {
      const top = it.top + offset
      let h = it.bottom - it.top
      const own = it.notes.reduce((a, n) => a + n.h, 0)
      // keep headings together with (the first lines of) what follows them
      const next = items[i + 1]
      if (it.keepWithNext && next && !next.manual) h = next.top - it.top + Math.min(next.bottom - next.top, 40)
      const k = Math.floor(top / pitch)
      let target: number | null = null
      let split = false
      if (forceNext) {
        target = contentTop(breakPage + 1)
        forceNext = false
      } else if (top < contentTop(k) - 0.5 && i > 0) {
        // landed in a top margin / gap after an oversized block
        target = contentTop(k)
      } else if (top > limit(k, own)) {
        target = contentTop(k + 1)
      } else if (top + h - lineDepth > limit(k, own) + 0.5 && top > contentTop(k) + 1 && !it.manual) {
        // a paragraph is split between pages at a line; anything else moves to the next page
        split = it.node.isTextblock && !it.keepWithNext && splitParagraph(view, it, offset, k)
        if (!split) target = contentTop(k + 1)
      }
      if (target !== null && i > 0) {
        const margin = target - prevBottom - offset
        breaks.push({ pos: it.pos, margin: Math.round(margin * 10) / 10 })
        offset += target - top
      }
      const page = Math.max(0, Math.floor((it.top + offset) / pitch))
      endAt(textBottom(it) + offset)
      if (it.notes.length) {
        fnUsed[page] = (fnUsed[page] ?? 0) + own
        ;(pageNotes[page] ??= []).push(...it.notes)
      }
      if (it.manual) {
        forceNext = true
        breakPage = Math.floor((it.top + offset) / pitch)
        // \\newpage fills the rest of the page (\\vfil): its notes stay at the bottom
        ends[breakPage] = Infinity
      }
      prevBottom = it.bottom
      lastBottom = it.bottom + offset
    })

    /** splits a paragraph that crosses the bottom of page k (and any page after) at line starts */
    function splitParagraph(v: EditorView, it: Item, off: number, k: number): boolean {
      opts.container.classList.add('measuring')
      const lines = lineBoxes(it.el, v.dom)
      const found = lines.map((ln) => ({ pos: lineStart(v, it.el, ln.clientTop), top: ln.top }))
      opts.container.classList.remove('measuring')
      if (lines.length < 2) return false
      // a text box reaches the face's descent (Latin Modern's hhea: 0.29em) below the baseline
      const depth = 0.29 * (parseFloat(getComputedStyle(it.el).fontSize) || 0)
      const own = it.notes.reduce((a, n) => a + n.h, 0)
      let page = k
      let shift = 0
      const pieces: Break[] = []
      for (let j = 1; j < lines.length; j++) {
        // TeX fills a page while the last baseline is within \\textheight: the line's descent may hang below
        if (lines[j].bottom - depth + off + shift <= limit(page, own) + 0.5) continue
        const start = found[j].pos
        if (start <= it.pos + 1 || start >= it.pos + it.node.nodeSize - 1) return false
        const y = lines[j].top + off + shift
        endAt(lines[j - 1].bottom + off + shift)
        const pageEnd = (page + 1) * pitch - g.gap
        const gap = contentTop(page + 1) - y
        pieces.push({ pos: start, margin: 0, gap: Math.round(gap * 10) / 10, fill: Math.max(0, Math.floor(pageEnd - y) - 1), top: Math.round((contentTop(page + 1) - (page + 1) * pitch) * 100) / 100 })
        shift += gap
        page += 1
      }
      // every line fits: only trailing space (a \vspace, a margin) crosses, which LaTeX drops at a break
      if (!pieces.length) return true
      breaks.push(...pieces)
      offset += shift
      return true
    }

    let pages = Math.max(1, Math.floor(Math.max(0, lastBottom - 1) / pitch) + 1)
    if (forceNext) pages += 1 // trailing manual break
    renderSheets(pages, g)
    renderHeads(g)
    lastPageEnds()
    renderNotes(pageNotes, g, ends.map((e) => (Number.isFinite(e) ? e : (undefined as unknown as number))))

    const same =
      breaks.length === current.length &&
      breaks.every((b, i) => b.pos === current[i].pos && Math.abs(b.margin - current[i].margin) < 0.6 && Math.abs((b.gap ?? 0) - (current[i].gap ?? 0)) < 0.6)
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
                if (b.gap !== undefined) {
                  const { gap, fill = 0, top = 0 } = b
                  return Decoration.widget(b.pos, () => pageGap(gap, fill, top), { side: -1, ignoreSelection: true, key: `pgap-${b.pos}-${gap}-${fill}-${top}` })
                }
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
        sheetsKey = ''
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
