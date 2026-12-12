import { Node, Extension, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { texJustify } from './texbreak'
import { registerPass, scheduleLayout, observeSize, layoutNow as layoutAll } from './layout'
import { floatSpec, syncFigures } from './figure'
import { FloatPlacer, floatParams, type Flt } from './floats'
import { layoutDisplays } from './display'
import { listGapGlue, readListGlue } from './lists'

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
  /** a break inside a paragraph before part `piece` of the inline formula at pos, which is broken across lines */
  piece?: number
  /** pages of floats between this break's page and the page it breaks to */
  skip?: number
  /** in print, the space above the block on its sheet (the top margin and the top floats) */
  ptop?: number
  /** the document's first block, moved down by floats at the top of the first page */
  first?: boolean
  /** the document's first block on a title page, moved down by its own space above (the stretch before the block) */
  tpFirst?: boolean
}

/** a float: where pagination sets it (pages.ts and floats.ts) */
interface FloatBox extends Flt {
  pos: number
  node: PMNode
  el: HTMLElement
  /** placed before the block items[before] */
  before: number
  /** set in the text (h): its margins, as the text flow sets them */
  mt: number
  mb: number
  /** the box's height in the layout (TeX's \\ht differs by the caption's last depth) */
  domH: number
}

/** where a float is drawn: in the text (h) or at y (the top of the box, from the top of the editor) */
interface FloatMark {
  pos: number
  here: boolean
  y: number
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
function lineStart(view: EditorView, el: HTMLElement, clientTop: number): { pos: number; piece: number } {
  /** piece: the part of an inline formula broken across lines (texbreak.ts), drawn by atom */
  type U = { node: globalThis.Node; off: number; atom?: HTMLElement; piece?: number }
  const units: U[] = []
  const walk = (n: globalThis.Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) for (let k = 0; k < (c.textContent ?? '').length; k++) units.push({ node: c, off: k })
      else if (c instanceof HTMLElement) {
        if (c.classList.contains('ProseMirror-separator') || c.classList.contains('ProseMirror-trailingBreak') || c.classList.contains('pgap') || c.classList.contains('tex-br') || c.classList.contains('tex-lsk')) continue
        if (c.classList.contains('tex-split')) c.querySelectorAll<HTMLElement>(':scope > .ml-piece').forEach((p, k) => units.push({ node: c, off: 0, atom: p, piece: k }))
        else if (c.contentEditable === 'false' || c.tagName === 'BR') units.push({ node: c, off: 0, atom: c })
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
  if (!u) return { pos: -1, piece: 0 }
  try {
    const atom = u.piece !== undefined ? (u.node as HTMLElement) : u.atom
    if (atom) return { pos: view.posAtDOM(atom.parentNode!, Array.prototype.indexOf.call(atom.parentNode!.childNodes, atom)), piece: u.piece ?? 0 }
    return { pos: view.posAtDOM(u.node, u.off), piece: 0 }
  } catch {
    return { pos: -1, piece: 0 }
  }
}

/**
 * Visual lines of a block, in coordinates relative to the editor: the boxes' extent (top, bottom), the baseline
 * (base) and where the line's text would start without the interline glue texbreak.ts adds above it (ttop:
 * the space a page break drops, .tex-lsk).
 */
function lineBoxes(el: HTMLElement, root: HTMLElement) {
  const base = root.getBoundingClientRect()
  const r = document.createRange()
  // the boxes of the text and of atoms (math, footnote marks): a wrapper's box can span two lines
  // (texbreak's line-break widget does), which would merge them. A text box spans Latin Modern's ascent
  // and descent (hhea: 1.127em and 0.29em) around the baseline.
  type Box = { rect: DOMRect; fs: number; skip: number }
  const all: Box[] = []
  /** the interline glue (px) of the .tex-lsk just passed: it is on the line of the text that follows it */
  let skip = 0
  const walk = (n: globalThis.Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) {
        r.selectNodeContents(c)
        const fs = parseFloat(getComputedStyle(c.parentElement!).fontSize) || 0
        for (const x of r.getClientRects()) {
          all.push({ rect: x, fs, skip })
          if (x.width > 0.5) skip = 0
        }
      } else if (c instanceof HTMLElement) {
        if (c.classList.contains('tex-lsk')) skip = parseFloat(c.style.paddingTop) || 0
        if (c.classList.contains('tex-br') || c.classList.contains('pgap') || c.classList.contains('tex-lsk')) continue
        if (c.contentEditable === 'false') {
          for (const x of c.getClientRects()) all.push({ rect: x, fs: 0, skip })
          skip = 0
        } else walk(c)
      }
    }
  }
  walk(el)
  const boxes = all.filter((x) => x.rect.width > 0.5 && x.rect.height > 0.5).sort((a, b) => a.rect.top - b.rect.top)
  const lines: { top: number; bottom: number; height: number; clientTop: number; clientLeft: number; base: number; ttop: number }[] = []
  // a text box is taller than the line spacing when lines are set close (it is the font's whole height):
  // boxes are on the same line when their middles are (inline math and atoms are centred on it too)
  let mid = -Infinity
  let half = 0
  /** per line: the text's baseline and top, the glue above it */
  const text: { base: number; top: number; skip: number }[] = []
  for (const { rect: x, fs, skip: sk } of boxes) {
    const last = lines[lines.length - 1]
    const m = (x.top + x.bottom) / 2
    if (last && Math.abs(m - mid) < Math.max(2, Math.min(half, x.height / 2))) {
      last.height = Math.max(last.height, x.bottom - last.clientTop)
      last.bottom = last.clientTop + last.height - base.top
      last.clientLeft = Math.min(last.clientLeft, x.left)
    } else {
      lines.push({ top: x.top - base.top, bottom: x.bottom - base.top, height: x.height, clientTop: x.top, clientLeft: x.left, base: NaN, ttop: NaN })
      text.push({ base: NaN, top: NaN, skip: 0 })
      mid = m
      half = x.height / 2
    }
    const t = text[text.length - 1]
    if (fs) {
      const b = x.bottom - 0.29 * fs - base.top
      if (!(t.base >= b)) t.base = b
      if (!(t.top <= x.top - base.top)) t.top = x.top - base.top
    }
    t.skip = Math.max(t.skip, sk)
  }
  lines.forEach((l, j) => {
    // a line of atoms only: its boxes' top, and a baseline a text's depth above their bottom
    const fs = parseFloat(getComputedStyle(el).fontSize) || 0
    l.base = Number.isNaN(text[j].base) ? l.bottom - 0.29 * fs : text[j].base
    l.ttop = (Number.isNaN(text[j].top) ? l.top : text[j].top) - text[j].skip
  })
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
  const lists = readListGlue(getComputedStyle(root))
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
        // the skips of a list: the class's \topsep, \itemsep, \parsep... with their own stretch and shrink
        const lg = lists ? listGapGlue(el, prev.el, lists) : null
        const g = lg && lg[0] > 0 ? { y: r.top - base, s: lg[2] * (gap / lg[0]), t: lg[1] * (gap / lg[0]), sumS: 0, sumT: 0 } : { y: r.top - base, s: gap * s, t: gap * t + ps, sumS: 0, sumT: 0 }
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

/**
 * A block that starts a page: TeX drops the interline glue above its first line there and sets the line \topskip
 * below the top, or as low as it is high when it is taller (texbreak.ts marks a paragraph whose first line has
 * either: data-tex-first, "glue excess"). What the block's top moves by.
 */
function pageTopShift(el: HTMLElement): number {
  const p = el.tagName === 'P' ? el : el.querySelector('p')
  const v = (p?.getAttribute('data-tex-first') ?? '').split(' ').map(Number)
  return v.length === 2 && v.every(Number.isFinite) ? v[1] - v[0] : 0
}

function pageGap(gap: number, fill: number, top: number, skip = 0) {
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
  wrap.append(a)
  // in print, a page of floats in between is a line a sheet high (on screen the gap spans it)
  for (let i = 0; i < skip; i++) {
    const s = document.createElement('span')
    s.className = 'pgap-skip'
    wrap.append(s)
  }
  wrap.append(b)
  return wrap
}

/** an empty block that, in print, breaks to a page of floats (pages.ts sets the floats on it) */
function fpSkip() {
  const d = document.createElement('div')
  d.className = 'fp-skip'
  d.contentEditable = 'false'
  return d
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
  /** the document changed since the page breaks were set: the decorations shown are mapped, perhaps wrongly */
  let mapped = false
  let dispatched = false
  let current: Break[] = []
  let currentMarks: FloatMark[] = []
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

  /** the pagination pass: whether it changed the pages */
  const layout = (view: EditorView): boolean => {
    theView = view
    dispatched = false
    try {
      layoutNow(view)
    } finally {
      opts.container.classList.remove('measuring')
    }
    return dispatched
  }
  /** a block's top and bottom from its offset parent's padding edge, as offsetTop but not rounded */
  const exactBox = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const op = el.offsetParent as HTMLElement | null
    const base = op ? op.getBoundingClientRect().top + op.clientTop : 0
    return { top: r.top - base, bottom: r.bottom - base }
  }
  const layoutNow = (view: EditorView) => {
    if (view.isDestroyed) return
    const g = opts.geometry()
    const pitch = g.height + g.gap
    const contentTop = (k: number) => k * pitch + g.margin
    const contentBottom = (k: number) => k * pitch + g.height - (g.bottom ?? g.margin)

    const counter: { n: number; s?: number } = { n: 0 }
    syncFigures(view)
    opts.container.classList.add('measuring')
    if (!layoutDisplays(opts.container)) markShortDisplays(opts.container)
    const items: Item[] = []
    const floats: FloatBox[] = []
    // the body's size: the float parameters of 10, 11 and 12pt, the depth of a line
    const fs0 = parseFloat(getComputedStyle(view.dom).fontSize) || 16
    view.state.doc.forEach((node, offset) => {
      const el = view.nodeDOM(offset) as HTMLElement | null
      if (!el || !(el instanceof HTMLElement)) return
      // figures and tables that float leave the text (measured out of it, .measuring sets them aside)
      const spec = node.type.name === 'figure' ? floatSpec(node.attrs.float) : node.type.name === 'table' && node.attrs.float ? floatSpec(node.attrs.fps ?? 'h') : null
      if (spec) {
        const cs = getComputedStyle(el)
        const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
        const domH = el.getBoundingClientRect().height
        let h = domH - pad
        let mt = parseFloat(cs.marginTop) || 0
        let mb = parseFloat(cs.marginBottom) || 0
        if (node.type.name === 'figure') {
          // the box ends at the caption's last baseline and depth (a descender's, 0.194em in cmr), not the line box's
          const cap = el.querySelector('.fig-caption')
          if (node.attrs.caption && cap) {
            const lastLine = (cap.textContent ?? '').split(/\n/).pop() ?? ''
            const brs = cap.querySelectorAll('.tex-br')
            let tail = lastLine
            if (brs.length) {
              const r = document.createRange()
              r.setStartAfter(brs[brs.length - 1])
              r.setEndAfter(cap.lastChild!)
              tail = r.toString()
            }
            const lh = parseFloat(getComputedStyle(cap).lineHeight) || fs0 * 1.2
            const depthCss = Math.max(0, (lh - 1.417 * fs0) / 2 + 0.29 * fs0)
            h += (/[gjpqy,;()[\]Q/]/.test(tail) ? 0.194 * fs0 : 0) - depthCss
          }
          // set in the text: \intextsep above and below (\@addtocurcol)
          mt = mb = -1
        }
        floats.push({ id: floats.length, type: node.type.name, spec, h, pos: offset, node, el, before: items.length, mt, mb, domH })
        return
      }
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
        // exact positions: offsetTop rounds to whole pixels, and a block whose position is near a half pixel
        // flips between two roundings as the decorations change, so the pages never settle
        ...exactBox(el),
        manual: node.type.name === 'pageBreak',
        keepWithNext: node.type.name === 'heading' || node.type.name === 'title',
        marginTop: parseFloat(getComputedStyle(el).marginTop) || 0,
        notes: opts.notes ? opts.notes(node, counter) : [],
      })
    })
    const cg = CLASS_GLUE[getComputedStyle(view.dom).getPropertyValue('--tex-glue').trim()] ?? CLASS_GLUE.std
    /** the margins of the blocks next to floats, unbroken (a break's margin replaces the top one) */
    const margins = new Map<HTMLElement, [number, number]>()
    for (const f of floats)
      for (const it of [items[f.before - 1], items[f.before], items[0]])
        if (it && !margins.has(it.el)) {
          const cs = getComputedStyle(it.el)
          margins.set(it.el, [parseFloat(cs.marginTop) || 0, parseFloat(cs.marginBottom) || 0])
        }
    const glue = measureGlue(view.dom, cg)
    const textWidth = (opts.container.querySelector('.ProseMirror') as HTMLElement | null)?.clientWidth ?? 624
    const sepH = measureNotes(items.flatMap((it) => it.notes), textWidth - (g.left ?? g.margin) - (g.right ?? g.margin))
    // the text stays in its natural flow (.measuring) while the pages are built: the paragraphs split at
    // page ends are measured in it too. One switch each way: each is a layout of the whole document.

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

    // LaTeX's float placement (floats.ts): \\@colht is the text height; floats at the top of a page push
    // its text down, floats at the bottom shorten it (\\@colroom)
    const placer = new FloatPlacer(floatParams(cg === CLASS_GLUE.ams ? 'ams' : 'std', (fs0 * 72.27) / 96, contentBottom(0) - contentTop(0)))
    const FP = placer.P
    for (const f of floats) {
      if (f.mt < 0) f.mt = f.mb = FP.intextsep
      // \\@largefloatcheck: a float taller than the page counts as \\textheight
      f.h = Math.min(f.h, FP.colht)
    }
    /** where the text of page k starts: below its top floats */
    const textTop = (k: number) => contentTop(k) + placer.topArea(k)
    const limit = (k: number, extra = 0) => contentBottom(k) - area(k, extra) - placer.botArea(k)
    /** where each page starts, in the unbroken layout's coordinates (the first page at the top) */
    const pageStart: number[] = [-Infinity]
    /** the glue of page k's text between from and to, and that of its floats */
    const pageGlue = (k: number, from: number, to: number) => {
      const a = glueBetween(glue, from, to)
      const b = placer.glue(k)
      return { s: a.s + b.s, t: a.t + b.t }
    }
    /** the break that starts each page (moved down when a float goes to the top of that page) */
    const opener: (Break | undefined)[] = []
    /** the page the text is on, and the baseline of its last line on each page */
    let curPage = 0
    const lastBase: number[] = []
    /** the last line or block set on the current page: its baseline (with the breaks) and bottom (without) */
    let last: { base: number; y: number; page: number } | null = null
    const startPage = (k: number, y: number, b?: Break) => {
      pageStart[k] = y
      opener[k] = b
      curPage = k
      last = null
    }
    const setLast = (base: number, y: number) => {
      last = { base, y, page: Math.max(0, Math.floor((base - 1) / pitch)) }
      curPage = last.page
      lastBase[last.page] = base
    }
    /** a break to the text of page n: the print margin above it is the sheet's top margin and n's top floats */
    const printTop = (target: number, n: number) => Math.round((target - n * pitch) * 100) / 100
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
      const gl = pageGlue(k, pageStart[k] ?? -Infinity, y)
      if (base <= lim + SLACK) return cost(badness(Math.max(0, lim - base), gl.t), penalty)
      return base - lim <= gl.s ? cost(badness(base - lim, gl.s), penalty) : Infinity
    }
    const decide = (k: number, own: number, base: number, y: number, penBefore: number, penAfter: number): boolean => {
      const lim = limit(k, own)
      if (base <= lim + SLACK) return true
      const from = pageStart[k] ?? -Infinity
      const over = base - lim
      const shrink = pageGlue(k, from, y).s
      if (over > shrink) return false
      if (!last || last.page !== k) return true
      const under = badness(Math.max(0, lim - last.base), pageGlue(k, from, last.y).t)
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
    /** \\maxdepth: half \\topskip, the class's size */
    const maxDepth = (Math.round((fs * 72.27) / 96) * 96) / 72.27 / 2
    /** the depth of a page's last line (\\@pagedp): a descender's, as most lines have one */
    const lastDepth = 0.194 * fs

    let offset = 0
    let prevBottom = 0
    let forceNext = false
    let breakPage = 0
    let lastBottom = 0

    /** text and floats already on page k move down by d: a float went to its top */
    const shiftPage = (k: number, d: number) => {
      const b = opener[k]
      if (b) {
        if (b.gap !== undefined) {
          b.gap = Math.round((b.gap + d) * 10) / 10
          b.top = Math.round(((b.top ?? 0) + d) * 100) / 100
        } else {
          b.margin = Math.round((b.margin + d) * 10) / 10
          b.ptop = Math.round(((b.ptop ?? g.margin) + d) * 100) / 100
        }
      } else if (k === 0 && items.length) {
        const mt = margins.get(items[0].el)?.[0] ?? 0
        const nb: Break = { pos: items[0].pos, margin: Math.round((mt + d) * 10) / 10, first: true }
        breaks.unshift(nb)
        opener[0] = nb
      }
      if (ends[k] !== undefined && Number.isFinite(ends[k])) ends[k] += d
      if (lastBase[k] !== undefined) lastBase[k] += d
      const l = last as { base: number; y: number; page: number } | null
      if (l && l.page === k) l.base += d
      offset += d
    }

    /** where each float is drawn */
    const marks: FloatMark[] = []
    const collapse = (a: number, b: number) => Math.max(a, b, 0) + Math.min(a, b, 0)
    /** \\@addtocurcol for the floats between items[i - 1] and items[i] */
    const meetFloats = (i: number) => {
      for (const f of floats) {
        if (f.before !== i) continue
        const k = curPage
        const l = last as { base: number; y: number; page: number } | null
        // \\@pageht: the text so far on this page (with its depth) and its footnotes
        const pageht = (l && l.page === k ? Math.max(0, l.base + lastDepth - textTop(k)) : 0) + area(k, 0)
        const topBefore = placer.topArea(k)
        const res = placer.addToCurCol(f, k, pageht)
        if (res === 'top') shiftPage(k, placer.topArea(k) - topBefore)
        else if (res === 'here') {
          // in the text: \\vskip\\intextsep, the box, \\vskip\\intextsep (the box's own margins, collapsing
          // with those of the blocks around it as the browser collapses them)
          const prev = items[i - 1]
          const next = items[i]
          const pm = prev ? (margins.get(prev.el)?.[1] ?? 0) : 0
          const nm = next ? (margins.get(next.el)?.[0] ?? 0) : 0
          const delta = collapse(pm, f.mt) + f.domH + collapse(f.mb, nm) - collapse(pm, nm)
          const y = (prev ? prev.bottom : 0) + offset + collapse(pm, f.mt)
          offset += delta
          // the next block's break (if any) is measured from the float's bottom
          prevBottom += collapse(pm, nm) - collapse(f.mb, nm)
          endAt(y + f.domH)
          if (l) setLast(l.base + delta, l.y)
          marks.push({ pos: f.pos, here: true, y })
        }
      }
    }

    items.forEach((it, i) => {
      meetFloats(i)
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
      let newPage = k
      let fromPage = k
      if (forceNext) {
        fromPage = breakPage
        newPage = placer.nextTextPage(breakPage)
        target = textTop(newPage) + extra

        forceNext = false
      } else if ((chapter || tpAt !== undefined) && i > 0) {
        const prevPage = Math.max(0, Math.floor((prevBottom + offset - 1) / pitch))
        fromPage = prevPage
        newPage = placer.nextTextPage(prevPage)
        target = textTop(newPage) + extra
      } else if (i === 0 && pageTopShift(it.el) > 0.05) {
        // the document's first line, taller than \\topskip: as much lower
        const d = pageTopShift(it.el)
        const b: Break = { pos: it.pos, margin: Math.round((it.marginTop + d) * 10) / 10, first: true }
        breaks.push(b)
        opener[0] = b
        offset += d
      } else if (tpAt !== undefined) {
        // the document's first block: its space above is the gap
        breaks.push({ pos: it.pos, margin: Math.round((it.marginTop + tpAt) * 10) / 10, tpFirst: true })
        offset += tpAt
      } else if (top < contentTop(k) - 0.5 && i > 0) {
        // landed in a top margin / gap after an oversized block
        target = textTop(k)
      } else if (top + h - lineDepth > limit(k, own) + SLACK && top > textTop(k) + 1 && !it.manual) {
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
        else {
          newPage = placer.nextTextPage(k)
          target = textTop(newPage)
        }
      }
      if (target !== null && i > 0) {
        target += pageTopShift(it.el)
        const margin = target - prevBottom - offset
        const b: Break = { pos: it.pos, margin: Math.round(margin * 10) / 10, ptop: printTop(target, newPage), skip: Math.max(0, newPage - fromPage - 1), ...(extra ? { extra } : {}) }
        breaks.push(b)
        startPage(newPage, it.top, b)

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
    meetFloats(items.length)

    /**
     * Splits a paragraph that crosses the bottom of page k (and any page after) at line starts,
     * or, with lastLine, only before its last line. Null when not even its first line goes on page k.
     * penBefore and penAfter: the penalties for breaking before and after the paragraph.
     */
    function splitLines(v: EditorView, it: Piece, off: number, k: number, own: number, penBefore: number, penAfter: number, lastLine = false): { shift: number; page: number } | null {
      const lines = lineBoxes(it.el, v.dom)
      const found = lines.map((ln) => ({ ...lineStart(v, it.el, ln.clientTop), top: ln.top }))
      // a line may hang below the page's last baseline by \\maxdepth (.5\\topskip): a deeper one counts as that much lower (§1003)
      const baseOf = (j: number, shift: number) => lines[j].base + Math.max(0, lines[j].bottom - lines[j].base - maxDepth) + off + shift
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
        // the line's text goes to the page's top: the interline glue above it is dropped (and a line taller than
        // \\topskip is set lower by its .tex-lsk, style.css)
        const y = lines[j].ttop + off + shift
        endAt(lines[j - 1].bottom + off + shift)
        lastBase[page] = baseOf(j - 1, shift)
        const pageEnd = (page + 1) * pitch - g.gap
        // the next page with text (pages of floats may come first) and its top floats
        const n = placer.nextTextPage(page)
        const gap = textTop(n) - y
        const b: Break = { pos: found[j].pos, margin: 0, gap: Math.round(gap * 10) / 10, fill: Math.max(0, Math.floor(pageEnd - y) - 1), top: printTop(textTop(n), n), skip: n - page - 1, ...(found[j].piece ? { piece: found[j].piece } : {}) }
        pieces.push(b)
        shift += gap
        page = n
        startPage(page, lines[j].top, b)
      }
      const valid = (j: number) => (found[j].pos > it.pos + 1 || (found[j].piece > 0 && found[j].pos > it.pos)) && found[j].pos < it.pos + it.node.nodeSize - 1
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
      const base = v.dom.getBoundingClientRect().top
      it.node.forEach((node, o) => {
        const pos = it.pos + 1 + o
        const el = v.nodeDOM(pos)
        if (!(el instanceof HTMLElement) || !el.getClientRects().length) return
        const r = el.getBoundingClientRect()
        kids.push({ pos, node, el, top: r.top - base, bottom: r.bottom - base })
      })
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
        // the next page with text (pages of floats may come first) and its top floats
        const n = placer.nextTextPage(page)
        const target = textTop(n) + pageTopShift(c.el)
        endAt(prev.bottom + off + shift)
        const b: Break = { pos: c.pos, margin: Math.round((target - (prev.bottom + off + shift)) * 10) / 10, nested: true, ptop: printTop(target, n), skip: n - page - 1 }
        breaks.push(b)
        shift += target - top
        page = n
        startPage(page, c.top, b)
        moved = j
        j--
      }
      return { shift, page }
    }

    let textPages = Math.max(1, Math.floor(Math.max(0, lastBottom - 1) / pitch) + 1)
    if (forceNext) textPages += 1 // trailing manual break
    // \end{document}'s \clearpage: what is still deferred goes on pages of floats
    const pages = Math.max(textPages, placer.clearPage(textPages - 1))
    renderSheets(pages, g)
    renderHeads(g)
    lastPageEnds()
    renderNotes(pageNotes, g, ends.map((e) => (Number.isFinite(e) ? e : (undefined as unknown as number))))

    // where the floats at the tops and bottoms of pages and on pages of floats go (\@makecol, \@cflt,
    // \@cflb: \floatsep between floats, \textfloatsep between them and the text)
    placer.pages.forEach((pg, k) => {
      if (!pg) return
      let y = contentTop(k)
      for (const f of pg.top as FloatBox[]) {
        marks.push({ pos: f.pos, here: false, y })
        y += f.h + FP.floatsep
      }
      if (pg.bot.length) {
        // \raggedbottom: the bottom floats follow the text (and its footnotes) at \textfloatsep; after
        // \newpage or at the end (\vfil) they sit at the foot of the page
        const e = ends[k]
        y =
          e === undefined || !Number.isFinite(e)
            ? contentBottom(k) - placer.botArea(k) + FP.textfloatsep
            : (pageNotes[k]?.length ? k * pitch + e + area(k, 0) : (lastBase[k] ?? k * pitch + e - lineDepth) + lastDepth) + FP.textfloatsep
        for (const f of pg.bot as FloatBox[]) {
          marks.push({ pos: f.pos, here: false, y })
          y += f.h + FP.floatsep
        }
      }
      if (pg.fpage) {
        const tops = placer.floatPageTops(pg.fpage)
        ;(pg.fpage as FloatBox[]).forEach((f, j) => marks.push({ pos: f.pos, here: false, y: contentTop(k) + tops[j] }))
      }
    })
    // (none should be left: \clearpage sets them all) out of the text all the same
    for (const f of floats) if (!marks.some((m) => m.pos === f.pos)) marks.push({ pos: f.pos, here: false, y: contentTop(pages - 1) })
    for (const m of marks) m.y = Math.round(m.y * 10) / 10

    const same =
      breaks.length === current.length &&
      breaks.every(
        (b, i) =>
          b.pos === current[i].pos &&
          b.piece === current[i].piece &&
          Math.abs(b.margin - current[i].margin) < 0.6 &&
          Math.abs((b.gap ?? 0) - (current[i].gap ?? 0)) < 0.6 &&
          (b.ptop ?? 0) === (current[i].ptop ?? 0) &&
          (b.top ?? 0) === (current[i].top ?? 0) &&
          (b.skip ?? 0) === (current[i].skip ?? 0),
      ) &&
      JSON.stringify(marks) === JSON.stringify(currentMarks)
    if (!same || mapped) {
      current = breaks
      currentMarks = marks
      mapped = false
      dispatched = true
      view.dispatch(view.state.tr.setMeta(key, { breaks, marks }).setMeta('addToHistory', false))
    }
  }


  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set, _old, state) {
        const meta = tr.getMeta(key) as { breaks: Break[]; marks: FloatMark[] } | undefined
        if (meta) {
          const decos: Decoration[] = []
          for (const b of meta.breaks) {
            if (b.gap !== undefined && b.piece) {
              // the line starts inside an inline formula broken across lines: its node view puts the gap before that part
              const { gap, fill = 0, top = 0, piece, skip = 0 } = b
              const node = state.doc.nodeAt(b.pos)
              if (!node) continue
              decos.push(Decoration.node(b.pos, b.pos + node.nodeSize, {}, { pageGap: { piece, key: `${gap}-${fill}-${top}-${skip}`, build: () => pageGap(gap, fill, top, skip) } }))
              continue
            }
            if (b.gap !== undefined) {
              const { gap, fill = 0, top = 0, skip = 0 } = b
              decos.push(Decoration.widget(b.pos, () => pageGap(gap, fill, top, skip), { side: -1, ignoreSelection: true, key: `pgap-${gap}-${fill}-${top}-${skip}` }))
              continue
            }
            const node = state.doc.nodeAt(b.pos)
            if (!node) continue
            // a title page's first block carries its own space above it (--tp-mt)
            if (b.tpFirst) {
              decos.push(Decoration.node(b.pos, b.pos + node.nodeSize, { class: 'tp-first', style: `--tp-mt:${b.margin}px` }))
              continue
            }
            // in print, a page of floats before this block is a sheet of its own: an empty block breaks to it
            for (let s = 0; s < (b.skip ?? 0); s++) decos.push(Decoration.widget(b.pos, fpSkip, { side: -1, ignoreSelection: true, key: `fpskip-${s}` }))
            const style = `--pb:${b.margin}px` + (b.ptop !== undefined ? `; --pbt:${b.ptop}px` : '') + (b.extra ? `; --pb-extra:${b.extra}px` : '')
            const attrs = { class: b.first ? 'pb0' : b.nested ? 'pb-in' : 'pb', style }
            decos.push(Decoration.node(b.pos, b.pos + node.nodeSize, attrs))
            // a run-in head (\paragraph) floats beside the paragraph after it: both move down together
            if (node.type.name === 'heading' && /^(sub)?paragraph$/.test(node.attrs.cmd ?? '')) {
              const end = b.pos + node.nodeSize
              const nx = state.doc.nodeAt(end)
              if (nx?.type.name === 'paragraph') decos.push(Decoration.node(end, end + nx.nodeSize, attrs))
            }
          }
          for (const m of meta.marks) {
            const node = state.doc.nodeAt(m.pos)
            if (!node) continue
            decos.push(Decoration.node(m.pos, m.pos + node.nodeSize, m.here ? { class: 'fl-here' } : { class: 'fl-abs', style: `--fl-y:${m.y}px` }))
          }
          return DecorationSet.create(state.doc, decos)

        }
        // a page break mapped through an edit can land mid-line: the next pass sends fresh ones
        if (tr.docChanged && set !== DecorationSet.empty) mapped = true
        return set.map(tr.mapping, tr.doc)
      },
    },
    props: {
      decorations(state) {
        return key.getState(state)
      },
    },
    view(view) {
      theView = view
      registerPass('pages', 20, layout)
      const unobserve = observeSize(view.dom, view)
      const onLoad = () => scheduleLayout(view)
      view.dom.addEventListener('load', onLoad, true)
      document.fonts?.ready.then(() => scheduleLayout(view))
      scheduleLayout(view)
      return {
        destroy: () => {
          unobserve()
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
        layoutAll(theView)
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
