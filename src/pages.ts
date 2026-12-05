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
  /** a break before a block inside a container (an environment, a list) rather than a top-level one */
  nested?: boolean
  /** space that belongs to the block itself and stays at the top of the page (a chapter's \\vspace*, a title page's gap); in print it is added to the margin */
  extra?: number
  /** the document's first block, moved down by its own space (no page break before it) */
  first?: boolean
}

/** blocks whose children (paragraphs, displays, lists) can be set on different pages, as LaTeX does */
const CONTAINERS = new Set(['envBlock', 'bulletList', 'orderedList', 'listItem', 'blockquote'])

/** a block being split between pages */
interface Piece {
  pos: number
  node: PMNode
  el: HTMLElement
}

export interface Note {
  html: string
  /** printed number, or null for unnumbered notes such as amsart's date */
  num: number | string | null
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
  /** its natural margin-top (measured without the page breaks' margins) */
  marginTop: number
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

/** the shares of a space between blocks that can shrink and stretch */
type Shares = [shrink: number, stretch: number]

/**
 * The class's vertical glue, as shares of the space it puts above a block (or below it, when its margin
 * is the larger), its \parskip's stretch (px) and its \clubpenalty and \widowpenalty.
 * Standard classes: \topsep 9pt plus 3pt minus 5pt around theorems and lists (a proof's 6pt plus 6pt),
 * \abovedisplayskip 12pt plus 3pt minus 7pt, \itemsep + \parsep 7pt plus 3pt minus 2pt, -3.5ex plus
 * -1ex minus -.2ex above a section and 2.3ex plus .2ex after it, \parskip 0pt plus 1pt.
 * amsart: nothing shrinks; theorems .5\baselineskip plus .2\baselineskip, lists and displays
 * \smallskip and \medskip (plus as much again), sections .7\linespacing plus \linespacing above;
 * no widows or clubs.
 */
interface ClassGlue {
  thm: Shares
  proof: Shares
  display: Shares
  list: Shares
  item: Shares
  headAbove: Shares
  headBelow: Shares
  parskip: number
  club: number
  widow: number
}

const PT = 96 / 72.27

const CLASS_GLUE: Record<string, ClassGlue> = {
  std: { thm: [0.5, 0.3], proof: [0, 1], display: [0.5, 0.25], list: [0.5, 0.3], item: [0.25, 0.4], headAbove: [0.06, 0.29], headBelow: [0, 0.09], parskip: PT, club: 150, widow: 150 },
  ams: { thm: [0, 0.4], proof: [0, 1], display: [0, 1], list: [0, 1], item: [0, 0], headAbove: [0, 1.43], headBelow: [0, 0], parskip: 0, club: 10000, widow: 10000 },
}

function glueShares(cg: ClassGlue, el: HTMLElement, above: boolean): Shares {
  const c = el.classList
  if (c.contains('env-block')) return c.contains('proof') ? cg.proof : cg.thm
  if (c.contains('math-display')) return above && c.contains('short-above') ? [0, 0] : cg.display
  switch (el.tagName) {
    case 'UL':
    case 'OL':
    case 'BLOCKQUOTE':
      return cg.list
    case 'LI':
      return cg.item
    case 'H1':
    case 'H2':
    case 'H3':
      return above ? cg.headAbove : cg.headBelow
  }
  return [0, 0]
}

interface Glue {
  /** the top of the block below the space, in the editor's coordinates */
  y: number
  /** how much the space can shrink and stretch */
  s: number
  t: number
  /** running totals up to and including this one */
  sumS: number
  sumT: number
}

/** the spaces between blocks, at every level (environments and lists included), in order */
function measureGlue(root: HTMLElement, cg: ClassGlue): Glue[] {
  const base = root.getBoundingClientRect().top
  const parskip = cg.parskip
  const out: Glue[] = []
  const p = root.querySelector(':scope > p')
  const spaced = !!p && parseFloat(getComputedStyle(p).marginBottom) > 0
  const walk = (parent: Element) => {
    let prev: { el: HTMLElement; bottom: number; mb: number } | null = null
    for (const el of Array.from(parent.children)) {
      if (!(el instanceof HTMLElement) || !el.getClientRects().length) continue
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      if (cs.position === 'absolute' || cs.float !== 'none') continue
      const mt = parseFloat(cs.marginTop) || 0
      if (prev) {
        const gap = Math.max(0, r.top - prev.bottom)
        // collapsed margins: the larger one is the space, as \addvspace keeps the larger skip
        // a run-in head floats beside the paragraph after it, whose margin is the head's beforeskip
        const runIn = el.tagName === 'P' && el.previousElementSibling instanceof HTMLElement && el.previousElementSibling.matches('h3[data-cmd]') ? el.previousElementSibling : null
        // \@startsection skips its beforeskip right after a heading (\@nobreak): only the afterskip is left
        const afterHead = /^H[1-3]$/.test(el.tagName) && /^H[1-3]$/.test(prev.el.tagName) && !el.matches('[data-cmd]')
        const owner = runIn ?? (afterHead ? prev.el : mt >= prev.mb ? el : prev.el)
        const above = runIn ? true : afterHead ? false : mt >= prev.mb
        let [s, t] = glueShares(cg, owner, above)
        // a heading's skips are \@startsection's (classstyle.ts puts them in custom properties, in px)
        const hs = /^H[1-3]$/.test(owner.tagName) ? getComputedStyle(owner) : null
        const own = hs ? (above ? [hs.getPropertyValue('--g-above-s'), hs.getPropertyValue('--g-above-t')] : ['0', hs.getPropertyValue('--g-below-t')]).map((v) => parseFloat(v)) : null
        if (own && own.every((v) => !isNaN(v))) {
          s = gap > 0 ? Math.min(1, own[0] / gap) : 0
          t = gap > 0 ? own[1] / gap : 0
        }
        // \\parskip before each paragraph; the parskip package's (paragraphs spaced apart) has plus 2pt,
        // and is a list's \\parsep too
        const ps = el.tagName === 'P' || (spaced && el.tagName === 'LI') ? (spaced ? 2 : 1) * parskip : 0
        const g = { y: r.top - base, s: gap * s, t: gap * t + ps, sumS: 0, sumT: 0 }
        if (g.s > 0 || g.t > 0) out.push(g)
      }
      if (el.classList.contains('env-block')) {
        const body = el.querySelector(':scope > .env-body')
        if (body) walk(body)
      } else if (/^(UL|OL|LI|BLOCKQUOTE)$/.test(el.tagName)) walk(el)
      prev = { el, bottom: r.bottom, mb: parseFloat(cs.marginBottom) || 0 }
    }
  }
  walk(root)
  out.sort((a, b) => a.y - b.y)
  let s = 0
  let t = 0
  for (const x of out) {
    x.sumS = s += x.s
    x.sumT = t += x.t
  }
  return out
}

/** the shrink and stretch of the spaces with from < y <= to */
function glueBetween(glue: Glue[], from: number, to: number): { s: number; t: number } {
  if (!(to > from)) return { s: 0, t: 0 }
  const upto = (y: number) => {
    let lo = 0
    let hi = glue.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (glue[m].y <= y) lo = m + 1
      else hi = m
    }
    return lo ? glue[lo - 1] : null
  }
  const a = upto(from)
  const b = upto(to)
  return { s: (b?.sumS ?? 0) - (a?.sumS ?? 0), t: (b?.sumT ?? 0) - (a?.sumT ?? 0) }
}

/** TeX's badness of a page short (or over) by t with stretch (or shrink) s */
export function badness(t: number, s: number): number {
  if (t <= 0) return 0
  if (s <= 0) return 10000
  const r = Math.floor((t * 297) / s)
  return r > 1290 ? 10000 : Math.floor((r * r * r + 131072) / 262144)
}

/** TeX's cost of a page break: a page as bad as \inf_bad (10000) is deplorable whatever the penalty */
function cost(b: number, penalty: number): number {
  if (penalty >= 10000) return Infinity // not a place to break at all
  return b < 10000 ? b + penalty : 100000
}

/**
 * The penalty for a page break right before el (after prev): -300 before a section (\@secpenalty),
 * none after a heading, -51 around lists, theorems and other list-like environments (\@beginparpenalty,
 * \@endparpenalty, \@itempenalty), none before a display (\predisplaypenalty).
 */
function penaltyBefore(el: HTMLElement, prev?: HTMLElement): number {
  if (prev && /^H[1-6]$/.test(prev.tagName)) return 10000
  if (el.classList.contains('math-display')) return 10000
  if (/^H[1-3]$/.test(el.tagName)) return -300
  const listy = (e: HTMLElement) => e.classList.contains('env-block') || /^(UL|OL|LI|BLOCKQUOTE)$/.test(e.tagName)
  if (listy(el) || (prev && listy(prev))) return -51
  return 0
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
/** our line positions drift from TeX's by up to ~0.5pt by a page's foot: a baseline that close still fits */
const SLACK = 1

export function createPagination(opts: {
  container: HTMLElement
  sheets: HTMLElement
  geometry: () => PageGeometry
  /** footnotes a top-level node puts on its page; counter numbers them in order */
  notes?: (node: PMNode, counter: { n: number; s?: number }) => Note[]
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

    const counter: { n: number; s?: number } = { n: 0 }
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
        marginTop: parseFloat(getComputedStyle(el).marginTop) || 0,
        notes: opts.notes ? opts.notes(node, counter) : [],
      })
    })
    const cg = CLASS_GLUE[getComputedStyle(view.dom).getPropertyValue('--tex-glue').trim()] ?? CLASS_GLUE.std
    const glue = measureGlue(view.dom, cg)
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
    /** where each page starts, in the unbroken layout's coordinates (the first page at the top) */
    const pageStart: number[] = [-Infinity]
    /** the last line or block set on the current page: its baseline (with the breaks) and bottom (without) */
    let last: { base: number; y: number; page: number } | null = null
    const startPage = (k: number, y: number) => {
      pageStart[k] = y
      last = null
    }
    const setLast = (base: number, y: number) => {
      last = { base, y, page: Math.max(0, Math.floor((base - 1) / pitch)) }
    }
    /**
     * Whether a line or block whose baseline is at base (bottom y in the unbroken layout) goes on page k.
     * It does when it fits. When it fits only by shrinking the glue between the blocks of the page
     * (\\topsep, \\abovedisplayskip... have a minus part), TeX weighs that page's badness against breaking
     * before it, which leaves the page short by what stretch there is: the cheaper wins, with the
     * penalties at the two breaks (penBefore before this line or block, penAfter after it).
     */
    /** the cost of a break on page k after a line or block whose baseline is at base (bottom y unbroken) */
    const breakCost = (k: number, own: number, base: number, y: number, penalty: number): number => {
      const lim = limit(k, own)
      const gl = glueBetween(glue, pageStart[k] ?? -Infinity, y)
      if (base <= lim + SLACK) return cost(badness(Math.max(0, lim - base), gl.t), penalty)
      return base - lim <= gl.s ? cost(badness(base - lim, gl.s), penalty) : Infinity
    }
    const decide = (k: number, own: number, base: number, y: number, penBefore: number, penAfter: number): boolean => {
      const lim = limit(k, own)
      if (base <= lim + SLACK) return true
      const from = pageStart[k] ?? -Infinity
      const over = base - lim
      const shrink = glueBetween(glue, from, y).s
      if (over > shrink) return false
      if (!last || last.page !== k) return true
      const under = badness(Math.max(0, lim - last.base), glueBetween(glue, from, last.y).t)
      return cost(badness(over, shrink), penAfter) <= cost(under, penBefore)
    }
    // a block's box ends a little below its last baseline (the line box under Latin Modern's hhea
    // metrics: (line-height - 1.417em) / 2 + 0.29em); TeX lets the last baseline reach \\textheight
    const pcs = getComputedStyle(view.dom)
    const fs = parseFloat(pcs.fontSize) || 16
    const lhPx = parseFloat(pcs.lineHeight) || fs * 1.2
    const lineDepth = Math.max(0, (lhPx - 1.417 * fs) / 2 + 0.29 * fs)
    // \maketitle in report/book (a titlepage) and the report's abstract page are set between \null\vfil … \vfil\null and
    // \newpage's \vfil: three equal stretches, one above the block and two below, so it starts a third of the free space down
    const tpOn = getComputedStyle(view.dom).getPropertyValue('--titlepage').trim() === '1'
    const tpGroup = (el: HTMLElement) => (el.matches('.doc-title, p[data-role]') ? 'title' : el.matches('.env-block[data-env="abstract"]') ? 'abstract' : null)
    const tpGap = new Map<number, number>()
    if (tpOn) {
      for (let i = 0; i < items.length; i++) {
        const kind = tpGroup(items[i].el)
        if (!kind || (i > 0 && tpGroup(items[i - 1].el) === kind)) continue
        let j = i
        while (j + 1 < items.length && tpGroup(items[j + 1].el) === kind) j++
        const cs = getComputedStyle(view.dom)
        const tail = parseFloat(cs.getPropertyValue(kind === 'title' ? '--tp-tail-title' : '--tp-tail-abs')) || 0
        const own = items.slice(i, j + 1).reduce((a, it) => a + it.notes.reduce((b, n) => b + n.h, 0), 0)
        const avail = limit(0, own) - contentTop(0)
        const end = items[i].marginTop + (items[j].bottom - items[i].top) + tail
        tpGap.set(i, Math.max(0, (avail - end) / 3))
        i = j
      }
    }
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
      // \chapter and \part start a page (\clearpage); its head keeps its own space above (\vspace*{50pt})
      const chapter = it.node.type.name === 'heading' && /^(chapter|part)$/.test(it.node.attrs.cmd ?? '')
      const tpAt = tpGap.get(i)
      let extra = chapter ? it.marginTop : 0
      if (tpAt !== undefined) extra = it.marginTop + tpAt
      if (forceNext) {
        target = contentTop(breakPage + 1) + extra
        forceNext = false
      } else if ((chapter || tpAt !== undefined) && i > 0) {
        const prevPage = Math.max(0, Math.floor((prevBottom + offset - 1) / pitch))
        target = contentTop(prevPage + 1) + extra
      } else if (tpAt !== undefined) {
        // the document's first block: its space above is the gap
        breaks.push({ pos: it.pos, margin: Math.round((it.marginTop + tpAt) * 10) / 10, first: true })
        offset += tpAt
      } else if (top < contentTop(k) - 0.5 && i > 0) {
        // landed in a top margin / gap after an oversized block
        target = contentTop(k)
      } else if (top + h - lineDepth > limit(k, own) + SLACK && top > contentTop(k) + 1 && !it.manual) {
        // a paragraph is split between pages at a line, an environment or a list between or inside
        // its children; anything else goes on this page whole or moves to the next
        const penB = penaltyBefore(it.el, items[i - 1]?.el)
        const penA = next ? penaltyBefore(next.el, it.el) : 0
        const r =
          !it.keepWithNext && it.node.isTextblock
            ? splitLines(view, it, offset, k, own, penB, penA)
            : !it.keepWithNext && CONTAINERS.has(it.node.type.name)
              ? splitContainer(view, it, offset, k, own, penB, penA)
              : decide(k, own, top + h - lineDepth, it.top + h, penB, penA)
                ? { shift: 0, page: k }
                : null
        if (r) offset += r.shift
        else target = contentTop(k + 1)
      }
      if (target !== null && i > 0) {
        const margin = target - prevBottom - offset
        breaks.push({ pos: it.pos, margin: Math.round(margin * 10) / 10, ...(extra ? { extra } : {}) })
        startPage(Math.floor(target / pitch), it.top)
        offset += target - top
      }
      setLast(it.bottom + offset - lineDepth, it.bottom)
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
      // the page after a title page or abstract page starts (\newpage)
      if (tpOn && tpGroup(it.el) && !(items[i + 1] && tpGroup(items[i + 1].el) === tpGroup(it.el))) {
        forceNext = true
        breakPage = Math.floor((it.top + offset) / pitch)
        // \newpage fills the page: its notes stay at the bottom
        ends[breakPage] = Infinity
      }
      prevBottom = it.bottom
      lastBottom = it.bottom + offset
    })

    /**
     * Splits a paragraph that crosses the bottom of page k (and any page after) at line starts,
     * or, with lastLine, only before its last line. Null when not even its first line goes on page k.
     * penBefore and penAfter: the penalties for breaking before and after the paragraph.
     */
    function splitLines(v: EditorView, it: Piece, off: number, k: number, own: number, penBefore: number, penAfter: number, lastLine = false): { shift: number; page: number } | null {
      opts.container.classList.add('measuring')
      const lines = lineBoxes(it.el, v.dom)
      const found = lines.map((ln) => ({ pos: lineStart(v, it.el, ln.clientTop), top: ln.top }))
      opts.container.classList.remove('measuring')
      // a text box reaches the face's descent (Latin Modern's hhea: 0.29em) below the baseline
      const depth = 0.29 * (parseFloat(getComputedStyle(it.el).fontSize) || 0)
      const baseOf = (j: number, shift: number) => lines[j].bottom - depth + off + shift
      const n = lines.length
      if (n < 2) return !lastLine && n && decide(k, own, baseOf(0, 0), lines[0].bottom, penBefore, penAfter) ? { shift: 0, page: k } : null
      // \\clubpenalty after a paragraph's first line, \\widowpenalty before its last (\\displaywidowpenalty
      // before a display)
      const widow = it.el.nextElementSibling?.classList.contains('math-display') ? Math.min(50, cg.widow) : cg.widow
      const pen = (j: number) => (j <= 0 ? penBefore : j >= n ? penAfter : (j === 1 ? cg.club : 0) + (j === n - 1 ? widow : 0))
      let page = k
      let shift = 0
      const pieces: Break[] = []
      const breakBefore = (j: number) => {
        const y = lines[j].top + off + shift
        endAt(lines[j - 1].bottom + off + shift)
        const pageEnd = (page + 1) * pitch - g.gap
        const gap = contentTop(page + 1) - y
        pieces.push({ pos: found[j].pos, margin: 0, gap: Math.round(gap * 10) / 10, fill: Math.max(0, Math.floor(pageEnd - y) - 1), top: Math.round((contentTop(page + 1) - (page + 1) * pitch) * 100) / 100 })
        shift += gap
        page += 1
        startPage(page, lines[j].top)
      }
      const valid = (j: number) => found[j].pos > it.pos + 1 && found[j].pos < it.pos + it.node.nodeSize - 1
      if (lastLine) {
        if (!valid(n - 1)) return null
        breakBefore(n - 1)
      } else {
        // the cost of breaking before line j (TeX fills a page while the last baseline is within
        // \\textheight: the line's descent may hang below)
        const costBefore = (j: number) => breakCost(page, own, baseOf(j - 1, shift), lines[j - 1].bottom, pen(j))
        const before = last && last.page === k ? last : null
        const natural = (j: number) => baseOf(j, shift) <= limit(page, own) + SLACK
        const feasible = (j: number) => breakCost(page, own, baseOf(j, shift), lines[j].bottom, 0) < Infinity
        /** the first line on the current page */
        let first = 0
        let j = 0
        while (j < n) {
          if (natural(j) || (j === first && page > k)) {
            j++
            continue
          }
          // line j fits only by shrinking the page's glue, or not at all: TeX breaks where it costs least
          // (the later of equals), which can be a few lines up (\\clubpenalty, \\widowpenalty), before
          // the paragraph or, shrinking the page, a few lines down
          let m = j
          while (m < n && feasible(m)) m++
          let best = -1
          let least = Infinity
          if (first === 0 && page === k && before) {
            least = breakCost(k, own, before.base, before.y, pen(0))
            if (least < Infinity) best = 0
          }
          for (let i = Math.max(first + 1, 1); i <= m; i++) {
            const c = costBefore(i)
            if (c < Infinity && c <= least && (i === n || valid(i))) {
              least = c
              best = i
            }
          }
          if (best <= 0) {
            if (first === 0 && page === k) return null
            best = j
            if (!valid(best)) break
          }
          if (best === n) break
          breakBefore(best)
          first = best
          j = best + 1
        }
      }
      setLast(baseOf(n - 1, shift), lines[n - 1].bottom)
      // every line fits: only trailing space (a \\vspace, a margin) crosses, which LaTeX drops at a break
      breaks.push(...pieces)
      return { shift, page }
    }

    /**
     * Splits an environment or a list that crosses the bottom of page k between its children, or inside
     * a child paragraph or list. Null when not even the first lines of its first child go on page k.
     */
    function splitContainer(v: EditorView, it: Piece, off: number, k: number, own: number, penBefore: number, penAfter: number): { shift: number; page: number } | null {
      const kids: (Piece & { top: number; bottom: number })[] = []
      opts.container.classList.add('measuring')
      const base = v.dom.getBoundingClientRect().top
      it.node.forEach((node, o) => {
        const pos = it.pos + 1 + o
        const el = v.nodeDOM(pos)
        if (!(el instanceof HTMLElement) || !el.getClientRects().length) return
        const r = el.getBoundingClientRect()
        kids.push({ pos, node, el, top: r.top - base, bottom: r.bottom - base })
      })
      opts.container.classList.remove('measuring')
      let page = k
      let shift = 0
      /** the child moved to the top of a page: it may only be split further, not moved again */
      let moved = -1
      let splitKid = -1
      for (let j = 0; j < kids.length; j++) {
        const c = kids[j]
        const prev = kids[j - 1]
        const top = c.top + off + shift
        const penB = j ? penaltyBefore(c.el, prev.el) : penBefore
        const penA = j < kids.length - 1 ? penaltyBefore(kids[j + 1].el, c.el) : penAfter
        const bottom = c.bottom + off + shift - lineDepth
        if (bottom <= limit(page, own) + SLACK) {
          setLast(bottom, c.bottom)
          continue
        }
        const r = c.node.isTextblock
          ? splitLines(v, c, off + shift, page, own, penB, penA)
          : CONTAINERS.has(c.node.type.name)
            ? splitContainer(v, c, off + shift, page, own, penB, penA)
            : moved === j || decide(page, own, bottom, c.bottom, penB, penA)
              ? { shift: 0, page }
              : null
        if (r) {
          shift += r.shift
          page = r.page
          if (r.shift) splitKid = j
          setLast(c.bottom + off + shift - lineDepth, c.bottom)
          continue
        }
        if (moved === j) continue // taller than a page and unbreakable: it hangs over
        // TeX never breaks right before a display (\\predisplaypenalty=10000): the paragraph's last line goes along
        if (c.node.type.name === 'mathDisplay' && prev?.node.isTextblock && splitKid !== j - 1) {
          const r = splitLines(v, prev, off + shift, page, own, 0, 0, true)
          if (r && r.shift) {
            shift += r.shift
            page = r.page
            splitKid = j - 1
            j-- // the display, now on the next page, is checked again
            moved = j + 1
            continue
          }
        }
        if (!prev) return null
        const target = contentTop(page + 1)
        endAt(prev.bottom + off + shift)
        breaks.push({ pos: c.pos, margin: Math.round((target - (prev.bottom + off + shift)) * 10) / 10, nested: true })
        shift += target - top
        page += 1
        startPage(page, c.top)
        moved = j
        j--
      }
      return { shift, page }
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
              .flatMap((b) => {
                if (b.gap !== undefined) {
                  const { gap, fill = 0, top = 0 } = b
                  return [Decoration.widget(b.pos, () => pageGap(gap, fill, top), { side: -1, ignoreSelection: true, key: `pgap-${b.pos}-${gap}-${fill}-${top}` })]
                }
                const node = state.doc.nodeAt(b.pos)
                if (!node) return []
                if (b.first) return [Decoration.node(b.pos, b.pos + node.nodeSize, { class: 'tp-first', style: `--tp-mt:${b.margin}px` })]
                const attrs = { class: b.nested ? 'pb-in' : 'pb', style: `--pb:${b.margin}px${b.extra ? `;--pb-extra:${b.extra}px` : ''}` }
                const out = [Decoration.node(b.pos, b.pos + node.nodeSize, attrs)]
                // a run-in head (\paragraph) floats beside the paragraph after it: both move down together
                const end = b.pos + node.nodeSize
                if (node.type.name === 'heading' && /^(sub)?paragraph$/.test(node.attrs.cmd ?? '')) {
                  const nx = state.doc.nodeAt(end)
                  if (nx?.type.name === 'paragraph') out.push(Decoration.node(end, end + nx.nodeSize, attrs))
                }
                return out
              }),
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
