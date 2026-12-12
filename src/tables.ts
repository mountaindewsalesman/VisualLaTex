import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, NodeSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { TableMap, CellSelection, addRowAfter, addRowBefore, addColumnAfter, addColumnBefore, selectedRect } from '@tiptap/pm/tables'
import { registerPass } from './layout'
import { naturalWidth, fontsGeneration } from './texbreak'
import { parseLength } from './vspace'
import { parseRules, isBooktabs, type RuleTok } from './tabrules'
import type { EditorView as View } from '@tiptap/pm/view'
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table'

/*
 * tabular as LaTeX sets it. The column spec is kept on the cells (alignment, the rules
 * on their sides, the width of a p{} column), the rules between rows on the rows, so the
 * tabular can be drawn and written back as it was.
 *
 * cell:  align (left | center | right | justify), bl / br (a vertical rule on the left / right),
 *        pw (width of a p{} column, as LaTeX writes it), ct (a \cline over this cell)
 * row:   rules: what is between it and the row above, in order (see RULES below)
 * table: end (the same below the last row), place (inline | left | center), float, caption (editable text),
 *        cappos (above | below the tabular), label, size (a size command in force for the tabular: \small…),
 *        stretch / extra (\arraystretch and \extrarowheight in force where the table was written; layout only)
 *
 * Layout, as the rest of the page, is done by the layout engine (layout.ts): the column widths are a pass of
 * their own ('tables', before the lines are broken: a p{} column's width is the width of its lines), the rules
 * are decorations of the cells, computed from the document alone (lengths in the tabular's em and ex).
 */

/** CSS for the width of a p{} column. */
export function cssWidth(w: string): string {
  const rel = /^\s*([\d.]*)\s*\\(textwidth|linewidth|columnwidth|hsize)\s*$/.exec(w)
  if (rel) return `calc(var(--text-w, 460px) * ${rel[1] || 1})`
  return `${Math.round(parseLength(w).px * 100) / 100}px`
}

/** the div around a table carries the table's own attributes */
const wrapperOf = (el: HTMLElement): HTMLElement => (el.parentElement?.classList.contains('tableWrapper') ? el.parentElement : el)

const flag = (name: string, attr: string, dflt = false) => ({
  default: dflt,
  parseHTML: (el: HTMLElement) => (dflt ? !el.hasAttribute(attr + '-off') : el.hasAttribute(attr)),
  renderHTML: (a: any) => (dflt ? (a[name] ? {} : { [attr + '-off']: '' }) : a[name] ? { [attr]: '' } : {}),
})

const cellAttrs = {
  // a rule is on the left of a cell, the last cell also has one on its right
  bl: flag('bl', 'data-bl', true),
  br: flag('br', 'data-br', true),
  ct: flag('ct', 'data-ct'),
  pw: {
    default: null,
    parseHTML: (el: HTMLElement) => el.getAttribute('data-pw'),
    renderHTML: (a: any) => (a.pw ? { 'data-pw': a.pw, style: `width: ${cssWidth(a.pw)}` } : {}),
  },
}

export const LCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs }
  },
})

export const LHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs }
  },
})

export const LRow = TableRow.extend({
  addAttributes() {
    return {
      rules: {
        default: 'h',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-rules') ?? '',
        renderHTML: (a: any) => ({ 'data-rules': a.rules }),
      },
    }
  },
})

/* ------------------------------------------------------------------------------------------- rules */

const PT = 96 / 72.27
/**
 * A length in a tabular: TeX points; quads (an em, \\fontdimen6) and x-heights of the tabular's font (q, x: `--tq` em
 * and .430555 em of the cell, whose font is the tabular's); and quads and x-heights of the document's font when
 * booktabs was loaded (Q, X: booktabs sets \\heavyrulewidth=.08em, \\aboverulesep=.4ex… in the preamble, so they are
 * lengths of the \\normalsize font, the same in a \\small tabular: --bt-em and --bt-ex, style.css).
 */
interface Len {
  pt: number
  q: number
  x: number
  Q: number
  X: number
}
const len = (pt = 0, o: Partial<Len> = {}): Len => ({ pt, q: 0, x: 0, Q: 0, X: 0, ...o })
const plus = (a: Len, b: Len): Len => ({ pt: a.pt + b.pt, q: a.q + b.q, x: a.x + b.x, Q: a.Q + b.Q, X: a.X + b.X })
const minus = (a: Len, b: Len): Len => ({ pt: a.pt - b.pt, q: a.q - b.q, x: a.x - b.x, Q: a.Q - b.Q, X: a.X - b.X })
const isZero = (l: Len) => [l.pt, l.q, l.x, l.Q, l.X].every((v) => Math.abs(v) < 1e-9)
const r5 = (v: number) => Math.round(v * 100000) / 100000
/** as CSS, in the cell (whose em is the tabular's font size); the cm fonts' x-height is .430555 of their size */
function cssLen(l: Len): string {
  const parts: string[] = []
  if (Math.abs(l.pt) > 1e-9) parts.push(`${r5(l.pt * PT)}px`)
  if (Math.abs(l.q) > 1e-9) parts.push(`${r5(l.q)}em * var(--tq, 1)`)
  if (Math.abs(l.x) > 1e-9) parts.push(`${r5(l.x * 0.430555)}em`)
  if (Math.abs(l.Q) > 1e-9) parts.push(`${r5(l.Q)} * var(--bt-em)`)
  if (Math.abs(l.X) > 1e-9) parts.push(`${r5(l.X)} * var(--bt-ex)`)
  if (!parts.length) return '0px'
  return parts.length === 1 && !parts[0].includes('*') ? parts[0] : `calc(${parts.join(' + ')})`
}
/** a length as written in the tabular (\\addlinespace[…], a rule's width): em and ex of the tabular's font */
function texLen(s: string | undefined, dflt: Len): Len {
  if (!s) return dflt
  const m = /^\s*([-+]?[\d.]+)\s*(em|ex)\s*$/.exec(s)
  if (m) return m[2] === 'em' ? len(0, { q: parseFloat(m[1]) }) : len(0, { x: parseFloat(m[1]) })
  const k = /^\s*([-+]?[\d.]*)\s*\\(defaultaddspace|cmidrulekern|heavyrulewidth|lightrulewidth|cmidrulewidth|aboverulesep|belowrulesep)\s*$/.exec(s)
  if (k) {
    const f = k[1] === '' || k[1] === '+' ? 1 : k[1] === '-' ? -1 : parseFloat(k[1])
    const v = { defaultaddspace: { Q: 0.5 }, cmidrulekern: { Q: 0.5 }, heavyrulewidth: { Q: 0.08 }, lightrulewidth: { Q: 0.05 }, cmidrulewidth: { Q: 0.03 }, aboverulesep: { X: 0.4 }, belowrulesep: { X: 0.65 } }[k[2]]!
    return len(0, Object.fromEntries(Object.entries(v).map(([u, n]) => [u, n * f])))
  }
  return len(parseLength(s).px / PT)
}

const RW = 0.4 // \arrayrulewidth
const DOUBLE = 2 // \doublerulesep

interface DrawnRule {
  y: Len
  t: Len
  /** columns (1-based) of a \cmidrule and its trims; ct: over the cells marked ct; none: across */
  cols?: [number, number]
  trimL?: Len
  trimR?: Len
  ct?: boolean
}

/** \cmidrule's trim: l and r take \cmidrulekern (.5em) or the length given in braces after them */
function trims(t: string | undefined): [Len, Len] {
  let l = len()
  let r = len()
  const s = t ?? ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c !== 'l' && c !== 'r') continue
    let v = len(0, { Q: 0.5 })
    if (s[i + 1] === '{') {
      const e = s.indexOf('}', i)
      v = texLen(s.slice(i + 2, e < 0 ? s.length : e), v)
      i = e < 0 ? s.length : e
    }
    if (c === 'l') l = v
    else r = v
  }
  return [l, r]
}

/**
 * The material between two rows, as TeX stacks it: its height and the rules in it. \hline is a rule of
 * \arrayrulewidth (\doublerulesep between two); booktabs (booktabs.sty \@BTrule, \@BTendrule) puts
 * \aboverulesep (.4ex; \abovetopsep, 0, over \toprule) above a rule and \belowrulesep (.65ex; \belowbottomsep, 0,
 * under \bottomrule) below it, \doublerulesep between two rules in a row; \cmidrule (.03em) takes
 * \aboverulesep above and \belowrulesep below, the next \cmidrule on the same line; \addlinespace is its length
 * (\defaultaddspace, .5em). Rules: \heavyrulewidth .08em, \lightrulewidth .05em. booktabs' ems and exes are those of the
 * document's font (Len.Q, Len.X), whatever the tabular's size.
 */
export function ruleStack(toks: RuleTok[]): { h: Len; rules: DrawnRule[] } {
  let y = len()
  const rules: DrawnRule[] = []
  /** booktabs' \@lastruleclass: 0 after a row, 1 after a rule followed by a rule, 2 after \addlinespace followed by one */
  let last = 0
  toks.forEach((t, i) => {
    const next = toks[i + 1]
    const nextBT = !!next && isBooktabs(next)
    if (t.k === 'h') {
      rules.push({ y, t: len(RW) })
      y = plus(y, len(RW))
      if (next?.k === 'h') y = plus(y, len(DOUBLE))
    } else if (t.k === 'c') {
      rules.push({ y, t: len(RW), ct: true })
      y = plus(y, len(RW))
    } else if (t.k === 'top' || t.k === 'mid' || t.k === 'bot') {
      const above = t.k === 'top' ? len() : len(0, { X: 0.4 })
      const below = t.k === 'bot' ? len() : len(0, { X: 0.65 })
      const w = texLen(t.w, len(0, { Q: t.k === 'mid' ? 0.05 : 0.08 }))
      if (last === 0) y = plus(y, above)
      else if (last === 1) y = plus(y, len(DOUBLE))
      rules.push({ y, t: w })
      y = plus(y, w)
      last = nextBT ? 1 : 0
      if (last !== 1) y = plus(y, below)
    } else if (t.k === 'add') {
      last = nextBT ? 2 : 0
      y = plus(y, texLen(t.w, len(0, { Q: 0.5 })))
    } else if (t.k === 'cm') {
      if (last === 0) y = plus(y, len(0, { X: 0.4 }))
      const w = texLen(t.w, len(0, { Q: 0.03 }))
      const [l, r] = trims(t.trim)
      rules.push({ y, t: w, cols: [t.a!, t.b!], trimL: l, trimR: r })
      if (next?.k === 'cm') last = 1
      else {
        y = plus(plus(y, w), len(0, { X: 0.65 }))
        last = 0
      }
    }
  })
  return { h: y, rules }
}

const layer = (x0: Len, x1: Len, y: Len, t: Len, fromBottom: boolean) => {
  const full = isZero(x0) && isZero(x1)
  const pos = `left ${cssLen(x0)} ${fromBottom ? 'bottom' : 'top'} ${cssLen(y)}`
  const w = full ? '100%' : `calc(100% - ${cssLen(plus(x0, x1))})`
  return `linear-gradient(#000 0 0) ${pos} / ${w} ${cssLen(t)} no-repeat`
}

/** the backgrounds that draw a stack's rules on a cell spanning columns c0..c1 (0-based) */
function cellLayers(st: { h: Len; rules: DrawnRule[] }, c0: number, c1: number, ct: boolean, fromBottom: boolean): string[] {
  const out: string[] = []
  for (const r of st.rules) {
    if (r.ct && !ct) continue
    let x0 = len()
    let x1 = len()
    if (r.cols) {
      const [a, b] = [r.cols[0] - 1, r.cols[1] - 1]
      if (c1 < a || c0 > b) continue
      if (c0 === a) x0 = r.trimL!
      if (c1 === b) x1 = r.trimR!
    }
    out.push(layer(x0, x1, fromBottom ? minus(minus(st.h, r.y), r.t) : r.y, r.t, fromBottom))
  }
  return out
}

const stackCache = new Map<string, { h: Len; rules: DrawnRule[] }>()
const stackOf = (s: string) => {
  let st = stackCache.get(s)
  if (!st) stackCache.set(s, (st = ruleStack(parseRules(s))))
  return st
}

/** the cells' decorations of a table (relative to the table's start): the space and rules above and below their rows */
const tableDecoCache = new WeakMap<PMNode, { from: number; to: number; style: string }[]>()
function tableDecos(table: PMNode): { from: number; to: number; style: string }[] {
  const hit = tableDecoCache.get(table)
  if (hit) return hit
  const out: { from: number; to: number; style: string }[] = []
  const map = TableMap.get(table)
  const end = String(table.attrs.end ?? '')
  const last = table.childCount - 1
  let rowPos = 0
  table.forEach((row, _o, ri) => {
    const above = stackOf(String(row.attrs.rules ?? ''))
    const below = ri === last && end ? stackOf(end) : null
    let cellPos = rowPos + 1
    row.forEach((cell) => {
      const rect = map.findCell(cellPos)
      const ct = !!cell.attrs.ct
      const css: string[] = []
      if (above.rules.length || !isZero(above.h)) {
        css.push(`--cpt: ${cssLen(above.h)}`)
        const ls = cellLayers(above, rect.left, rect.right - 1, ct, false)
        if (ls.length) css.push(`--rt: ${ls.join(', ')}`)
      }
      if (below && (below.rules.length || !isZero(below.h))) {
        css.push(`--cpb: ${cssLen(below.h)}`)
        const ls = cellLayers(below, rect.left, rect.right - 1, false, true)
        if (ls.length) css.push(`--rb: ${ls.join(', ')}`)
      }
      if (css.length) out.push({ from: cellPos, to: cellPos + cell.nodeSize, style: css.join('; ') })
      cellPos += cell.nodeSize
    })
    rowPos += row.nodeSize
  })
  tableDecoCache.set(table, out)
  return out
}

function ruleDecorations(doc: PMNode): DecorationSet {
  const decos: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'table') {
      for (const d of tableDecos(node)) decos.push(Decoration.node(pos + 1 + d.from, pos + 1 + d.to, { style: d.style }))
      return false
    }
    return node.isBlock && !node.isTextblock
  })
  return DecorationSet.create(doc, decos)
}

const rulesKey = new PluginKey<DecorationSet>('tableRules')

/* ---------------------------------------------------------------------------------------- styles */

export type TableStyle = 'booktabs' | 'grid' | 'plain'

/** the style a table is drawn in: booktabs if it has booktabs' rules, a grid if \hline or vertical rules, else plain */
export function tableStyleOf(table: PMNode): TableStyle {
  const toks = [String(table.attrs.end ?? '')]
  let vrules = false
  table.forEach((row) => {
    toks.push(String(row.attrs.rules ?? ''))
    row.forEach((c) => (vrules ||= c.attrs.bl !== false || c.attrs.br !== false))
  })
  const all = toks.flatMap((s) => parseRules(s))
  if (all.some(isBooktabs)) return 'booktabs'
  return all.length || vrules ? 'grid' : 'plain'
}

/** a row of header cells (the first row of a table made here) */
const isHeaderRow = (row: PMNode) => row.childCount > 0 && Array.from({ length: row.childCount }, (_, i) => row.child(i)).every((c) => c.type.name === 'tableHeader')

/** a table's rows and cells redrawn in a style: booktabs (\toprule, \midrule under a header row, \bottomrule, no vertical rules), a grid (|l|l| and \hline everywhere), plain */
function restyle(tr: Transaction, pos: number, style: TableStyle) {
  const table = tr.doc.nodeAt(pos)
  if (!table) return
  let rowPos = pos + 1
  table.forEach((row, _o, ri) => {
    const rules = style === 'grid' ? 'h' : style === 'booktabs' ? (ri === 0 ? 'top' : ri === 1 && isHeaderRow(table.child(0)) ? 'mid' : '') : ''
    if (row.attrs.rules !== rules) tr.setNodeMarkup(rowPos, undefined, { ...row.attrs, rules })
    let cellPos = rowPos + 1
    row.forEach((cell, _c, ci) => {
      const bl = style === 'grid'
      const br = style === 'grid' && ci === row.childCount - 1
      if (cell.attrs.bl !== bl || cell.attrs.br !== br || cell.attrs.ct) tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, bl, br, ct: false })
      cellPos += cell.nodeSize
    })
    rowPos += row.nodeSize
  })
  const end = style === 'grid' ? 'h' : style === 'booktabs' ? 'bot' : ''
  tr.setNodeMarkup(pos, undefined, { ...table.attrs, end })
}

/** the table the table commands act on: a selected table, all of its cells selected, or the caret in it */
export function tableTarget(state: EditorState): { pos: number; node: PMNode } | null {
  const sel = state.selection
  if (sel instanceof NodeSelection && sel.node.type.name === 'table') return { pos: sel.from, node: sel.node }
  const $p = sel instanceof CellSelection ? sel.$anchorCell : sel.$from
  for (let d = $p.depth; d > 0; d--) {
    const n = $p.node(d)
    if (n.type.name !== 'table') continue
    // a text selection or some of the cells: those get the change, not the table
    if (sel instanceof CellSelection ? !(sel.isRowSelection() && sel.isColSelection()) : !sel.empty) return null
    return { pos: $p.before(d), node: n }
  }
  return null
}

/** the size commands a table can be set in, smallest first */
export const TABLE_SIZES = ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge']

/* ---------------------------------------------------------------------------------------- rows and columns */

/**
 * prosemirror-tables makes new cells with the schema's defaults: a new row or column takes its column spec
 * (alignment, p{} width, vertical rules) from the cells next to it, and a new row the rules of the table's body.
 */
function withSpec(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, cmd: typeof addRowAfter, kind: 'row' | 'col', after: boolean): boolean {
  if (!dispatch) return cmd(state)
  let rect: ReturnType<typeof selectedRect>
  try {
    rect = selectedRect(state)
  } catch {
    return false
  }
  const style = tableStyleOf(rect.table)
  // the rules a new row of the body gets: \hline if the body's rows have it, else none
  const old = rect.table
  const bodyRule = (old.childCount > 1 && parseRules(old.child(old.childCount - 1).attrs.rules).some((t) => t.k === 'h')) || (old.childCount <= 1 && style === 'grid') ? 'h' : ''
  const tablePos = rect.tableStart - 1
  return cmd(state, (tr) => {
    const table = tr.doc.nodeAt(tablePos)
    if (!table) return dispatch(tr)
    const map = TableMap.get(table)
    const start = tablePos + 1
    const cellAt = (r: number, c: number) => {
      if (r < 0 || r >= map.height || c < 0 || c >= map.width) return null
      const p = map.map[r * map.width + c]
      return { pos: start + p, node: table.nodeAt(p)! }
    }
    if (kind === 'row') {
      const ri = after ? rect.bottom : rect.top
      const ref = after ? ri - 1 : ri + 1
      // the new row, and the row it was put before when it is now the first
      let rowPos = start
      for (let i = 0; i < ri; i++) rowPos += table.child(i).nodeSize
      const row = table.child(ri)
      let rules = bodyRule
      if (ri === 0 && table.childCount > 1) {
        rules = String(table.child(1).attrs.rules ?? '')
        tr.setNodeMarkup(rowPos + row.nodeSize, undefined, { ...table.child(1).attrs, rules: bodyRule })
      }
      tr.setNodeMarkup(rowPos, undefined, { ...row.attrs, rules })
      for (let c = 0; c < map.width; c++) {
        const cell = cellAt(ri, c)
        const src = cellAt(ref, c)
        if (!cell || !src || cell.pos < rowPos || cell.pos > rowPos + row.nodeSize) continue
        const a = src.node.attrs
        tr.setNodeMarkup(cell.pos, undefined, { ...cell.node.attrs, align: a.align, pw: a.pw, bl: a.bl, br: a.br, ct: false })
      }
    } else {
      const ci = after ? rect.right : rect.left
      const ref = after ? ci - 1 : ci + 1
      for (let r = 0; r < map.height; r++) {
        const cell = cellAt(r, ci)
        const src = cellAt(r, ref)
        if (!cell || !src || cell.node.attrs.colspan > 1 || map.colCount(cell.pos - start) !== ci) continue
        const a = src.node.attrs
        const lastCol = ci === map.width - 1
        tr.setNodeMarkup(cell.pos, undefined, { ...cell.node.attrs, align: a.align, pw: a.pw, bl: style === 'grid' || (ci > 0 && a.bl), br: lastCol ? a.br : false, ct: false })
      }
    }
    dispatch(tr)
  })
}

/* ---------------------------------------------------------------------------------------- the view */

const views = new Set<LTableView>()

/**
 * The wrapper div carries the table's attributes (placement, size, caption). The caption is a plain-text editable element
 * outside the table's content; its text is the table's `caption` attribute. The columns are laid out by the 'tables'
 * layout pass (layoutColumns).
 */
class LTableView {
  dom = document.createElement('div')
  contentDOM: HTMLElement
  private table: HTMLTableElement
  private colgroup: HTMLTableColElement
  private cap: HTMLElement | null = null
  private capText!: HTMLElement
  /** what the columns were laid out for: the table, its fonts and the text width */
  private laidOut = ''
  private laidFor: PMNode | null = null
  constructor(private node: PMNode, private view: View, private getPos: () => number | undefined) {
    this.dom.className = 'tableWrapper'
    this.table = this.dom.appendChild(document.createElement('table'))
    this.colgroup = this.table.appendChild(document.createElement('colgroup')) as HTMLTableColElement
    this.contentDOM = this.table.appendChild(document.createElement('tbody'))
    this.sync()
    views.add(this)
  }
  private sync() {
    const a = this.node.attrs
    const set = (k: string, v: string | null) => (v === null ? this.dom.removeAttribute(k) : this.dom.setAttribute(k, v))
    set('data-place', a.place ?? 'center')
    set('data-end', a.end ?? '')
    set('data-size', a.size && a.size !== 'normalsize' ? a.size : null)
    set('data-float', a.float ? '' : null)
    set('data-fps', a.float ? (a.fps ?? 'h') : null)
    set('data-label', a.label || null)
    set('data-caption', a.caption ?? null)
    set('data-cappos', a.caption != null ? a.cappos ?? 'below' : null)
    this.dom.style.setProperty('--stretch', String(a.stretch ?? 1))
    this.dom.style.setProperty('--extra', a.extra ? `${Math.round(parseLength(a.extra).px * 100) / 100}px` : '0px')
    if (a.caption != null) {
      if (!this.cap) {
        this.cap = document.createElement('div')
        this.cap.className = 'tab-caption'
        // "Table N:" is not editable; its text is a separate editing host so it can take the focus on its own
        this.cap.contentEditable = 'false'
        this.capText = this.cap.appendChild(document.createElement('span'))
        this.capText.className = 'cap-text'
        this.capText.setAttribute('contenteditable', 'plaintext-only')
        this.capText.spellcheck = true
        this.capText.addEventListener('input', () => this.captionInput())
      }
      if (this.capText.textContent !== a.caption) this.capText.textContent = a.caption
      if (a.cappos === 'above') {
        if (this.cap.nextSibling !== this.table) this.dom.insertBefore(this.cap, this.table)
      } else if (this.cap.previousSibling !== this.table) this.dom.appendChild(this.cap)
    } else if (this.cap) {
      this.cap.remove()
      this.cap = null
    }
  }
  /** the caption's text is the table's `caption` attribute */
  private captionInput() {
    const pos = this.getPos()
    if (pos === undefined || !this.cap) return
    const text = (this.capText.textContent ?? '').replace(/\n/g, ' ')
    if (text === this.node.attrs.caption) return
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, caption: text }))
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.sync()
    return true
  }
  destroy() {
    views.delete(this)
  }
  /** the 'tables' layout pass: the columns, when the table, its fonts or the text width changed */
  layout() {
    if (!this.dom.isConnected) return
    const cs = getComputedStyle(this.table)
    const key = `${fontsGeneration()}|${cs.fontFamily}|${cs.fontSize}|${cs.lineHeight}|${getComputedStyle(this.dom).getPropertyValue('--text-w')}`
    if (key === this.laidOut && this.node === this.laidFor) return
    const pos = this.getPos()
    if (pos === undefined) return
    if (layoutColumns(this.view, this.node, pos, this.dom, this.table, this.colgroup, this.contentDOM)) {
      this.laidOut = key
      this.laidFor = this.node
    }
  }
  private inCaption(t: Node | null) {
    return !!this.cap && !!t && this.cap.contains(t)
  }
  stopEvent(e: Event) {
    if (!this.inCaption(e.target as Node)) return false
    const k = e as KeyboardEvent
    if (e.type === 'keydown' && k.key === 'Enter') e.preventDefault()
    // select-all would take the whole document: keep it to the caption
    if (e.type === 'keydown' && (k.ctrlKey || k.metaKey) && k.key.toLowerCase() === 'a') {
      e.preventDefault()
      getSelection()?.selectAllChildren(this.capText)
    }
    return true
  }
  ignoreMutation(m: { target: Node; type: string }) {
    if (this.inCaption(m.target)) return true
    return !this.contentDOM.contains(m.target) && m.type !== 'selection'
  }
}

/**
 * Column widths as TeX sets them (\halign): a column is as wide as its widest single-column cell, the natural width of
 * the cell's text (its words in TeX's widths and the interword glue at its natural width, texbreak.ts) plus 2 \tabcolsep
 * (and the rules beside it); a p{} cell is as wide as given; a \multicolumn wider than the columns it spans adds the
 * difference to the last of them (array.sty / latex.ltx \@mkpream, \multispan). Text wider than its cell is not wrapped
 * or squeezed: it overflows, as an overfull hbox does. Also measures the baseline of a line (--bl) so rows can be given
 * TeX's strut. Returns false when a font the text needs is still loading (the widths are then the browser's).
 */
function layoutColumns(view: View, node: PMNode, pos: number, dom: HTMLElement, table: HTMLTableElement, colgroup: HTMLTableColElement, tbody: HTMLElement): boolean {
  // where the baseline of a line is in its line box: of the text around the table (--bl, for the table's spacing from the
  // lines above and below it) and of the table's own font (--tbl, for the rows' struts)
  const baseline = (font: string | null) => {
    const probe = dom.appendChild(document.createElement('p'))
    probe.style.cssText = `position:absolute;visibility:hidden;margin:0;text-indent:0;white-space:nowrap${font ?? ''}`
    probe.innerHTML = 'x<span style="display:inline-block;width:0;height:0"></span>'
    const bl = (probe.lastElementChild as HTMLElement).getBoundingClientRect().bottom - probe.getBoundingClientRect().top
    probe.remove()
    return `${Math.round(bl * 100) / 100}px`
  }
  const tcs = getComputedStyle(table)
  const bl = baseline(null)
  if (dom.style.getPropertyValue('--bl') !== bl) dom.style.setProperty('--bl', bl)
  const fontOf = (cs: CSSStyleDeclaration) => `;font-family:${cs.fontFamily};font-size:${cs.fontSize};line-height:${cs.lineHeight}`
  const tf = fontOf(tcs)
  const tbl = tf === fontOf(getComputedStyle(dom)) ? bl : baseline(tf)
  if (table.style.getPropertyValue('--tbl') !== tbl) table.style.setProperty('--tbl', tbl)
  const map = TableMap.get(node)
  const ncols = map.width
  if (!ncols) return true
  let exact = true
  const cells: { c0: number; span: number; w: number }[] = []
  const range = document.createRange()
  const sizer = dom.appendChild(document.createElement('div'))
  sizer.style.cssText = 'position:absolute;visibility:hidden;height:0'
  let rowPos = pos + 1
  let ri = 0
  for (const tr of Array.from(tbody.children) as HTMLTableRowElement[]) {
    const row = node.maybeChild(ri++)
    let cellPos = rowPos + 1
    const tds = Array.from(tr.cells)
    row?.forEach((cell, _o, ci) => {
      const td = tds[ci]
      const at = cellPos
      cellPos += cell.nodeSize
      if (!td) return
      const rect = map.findCell(at - pos - 1)
      const span = rect.right - rect.left
      const cs = getComputedStyle(td)
      const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      let inner: number
      if (td.style.width) {
        sizer.style.width = td.style.width
        inner = sizer.getBoundingClientRect().width
      } else {
        inner = parseFloat(cs.minWidth) || 0
        let off = at + 1
        cell.forEach((child) => {
          const el = view.nodeDOM(off) as HTMLElement | null
          if (el instanceof HTMLElement) {
            let w = child.isTextblock ? naturalWidth(view, child, off, el) : null
            if (w === null) {
              if (child.isTextblock) exact = false
              range.selectNodeContents(el)
              w = range.getBoundingClientRect().width
            }
            inner = Math.max(inner, w)
          }
          off += child.nodeSize
        })
      }
      cells.push({ c0: rect.left, span, w: inner + pad })
    })
    if (row) rowPos += row.nodeSize
  }
  sizer.remove()
  const w = new Array<number>(ncols).fill(0)
  for (const x of cells) if (x.span === 1) w[x.c0] = Math.max(w[x.c0], x.w)
  for (const x of cells.filter((x) => x.span > 1).sort((a, b) => a.span - b.span)) {
    const last = Math.min(ncols, x.c0 + x.span) - 1
    let have = 0
    for (let j = x.c0; j <= last; j++) have += w[j]
    if (x.w > have) w[last] += x.w - have
  }
  while (colgroup.children.length < ncols) colgroup.appendChild(document.createElement('col'))
  while (colgroup.children.length > ncols) colgroup.lastElementChild!.remove()
  Array.from(colgroup.children).forEach((col, j) => {
    const v = `${w[j]}px`
    if ((col as HTMLElement).style.width !== v) (col as HTMLElement).style.width = v
  })
  table.style.tableLayout = 'fixed'
  const tw = `${w.reduce((a, b) => a + b, 0)}px`
  if (table.style.width !== tw) table.style.width = tw
  return exact
}

/* ---------------------------------------------------------------------------------------- the node */

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    latexTable: {
      /** draws the table (selected, or the one the caret is in) in a style: booktabs, a grid of rules, or none */
      setTableStyle: (style: TableStyle) => ReturnType
      /** sets the size the table is set in (\small…; null or 'normalsize': the text's); false if no table is the target (tableTarget) */
      setTableSize: (size: string | null) => ReturnType
      /** the next size up or down for the table; false if no table is the target */
      stepTableSize: (dir: 1 | -1) => ReturnType
    }
  }
}

export const LTable = Table.extend({
  // before the editor's own Tab (which keeps the focus in the editor and does nothing else): Tab and Shift-Tab move
  // between the cells, Tab in the last cell adds a row
  priority: 101,
  addNodeView() {
    return ({ node, view, getPos }) => new LTableView(node, view, getPos as () => number | undefined)
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      end: { default: 'h', parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-end') ?? '', renderHTML: () => ({}) },
      place: { default: 'center', parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-place') ?? 'center', renderHTML: () => ({}) },
      float: { default: false, parseHTML: (el: HTMLElement) => wrapperOf(el).hasAttribute('data-float'), renderHTML: () => ({}) },
      /** a table float's placement specifier as written ('' none, the default tbp); null: [h] (made here) */
      fps: { default: null, parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-fps'), renderHTML: () => ({}) },
      caption: { default: null, parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-caption'), renderHTML: () => ({}) },
      label: { default: null, parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-label'), renderHTML: () => ({}) },
      cappos: { default: 'below', parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-cappos') ?? 'below', renderHTML: () => ({}) },
      /** the size command the tabular is set in (null: the text's) */
      size: { default: null, parseHTML: (el: HTMLElement) => wrapperOf(el).getAttribute('data-size'), renderHTML: () => ({}) },
      stretch: { default: 1, parseHTML: (el: HTMLElement) => parseFloat(wrapperOf(el).style.getPropertyValue('--stretch')) || 1, renderHTML: () => ({}) },
      extra: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
    }
  },
  addCommands() {
    const parent = this.parent?.() ?? {}
    return {
      ...parent,
      /** a new table is a booktabs tabular (style: 'grid' for |l|l| and \hline, 'plain' for none) with a header row */
      insertTable:
        ({ rows = 3, cols = 3, withHeaderRow = true, style = 'booktabs' }: { rows?: number; cols?: number; withHeaderRow?: boolean; style?: TableStyle } = {}) =>
        ({ tr, dispatch, editor }) => {
          const s = editor.schema
          const cell = (header: boolean, ci: number) =>
            (header ? s.nodes.tableHeader : s.nodes.tableCell).createAndFill({ bl: style === 'grid', br: style === 'grid' && ci === cols - 1 })!
          const body: PMNode[] = []
          for (let r = 0; r < rows; r++) {
            const rules = style === 'grid' ? 'h' : style === 'booktabs' ? (r === 0 ? 'top' : r === 1 && withHeaderRow ? 'mid' : '') : ''
            body.push(s.nodes.tableRow.create({ rules }, Array.from({ length: cols }, (_, ci) => cell(withHeaderRow && r === 0, ci))))
          }
          const node = s.nodes.table.create({ end: style === 'grid' ? 'h' : style === 'booktabs' ? 'bot' : '' }, body)
          if (dispatch) {
            const offset = tr.selection.from + 1
            tr.replaceSelectionWith(node).scrollIntoView().setSelection(TextSelection.near(tr.doc.resolve(offset)))
          }
          return true
        },
      addRowAfter: () => ({ state, dispatch }) => withSpec(state, dispatch, addRowAfter, 'row', true),
      addRowBefore: () => ({ state, dispatch }) => withSpec(state, dispatch, addRowBefore, 'row', false),
      addColumnAfter: () => ({ state, dispatch }) => withSpec(state, dispatch, addColumnAfter, 'col', true),
      addColumnBefore: () => ({ state, dispatch }) => withSpec(state, dispatch, addColumnBefore, 'col', false),
      setTableStyle:
        (style: TableStyle) =>
        ({ state, tr, dispatch }) => {
          const t = tableTarget(state) ?? (state.selection instanceof CellSelection ? { pos: state.selection.$anchorCell.before(-1), node: state.selection.$anchorCell.node(-1) } : null)
          if (!t) return false
          if (dispatch) restyle(tr, t.pos, style)
          return true
        },
      setTableSize:
        (size: string | null) =>
        ({ state, tr, dispatch }) => {
          const t = tableTarget(state)
          if (!t) return false
          const v = size && size !== 'normalsize' && TABLE_SIZES.includes(size) ? size : null
          if (dispatch) tr.setNodeMarkup(t.pos, undefined, { ...t.node.attrs, size: v })
          return true
        },
      stepTableSize:
        (dir: 1 | -1) =>
        ({ state, tr, dispatch }) => {
          const t = tableTarget(state)
          if (!t) return false
          const i = TABLE_SIZES.indexOf(t.node.attrs.size ?? 'normalsize')
          const next = TABLE_SIZES[Math.max(0, Math.min(TABLE_SIZES.length - 1, i + dir))]
          if (dispatch) tr.setNodeMarkup(t.pos, undefined, { ...t.node.attrs, size: next === 'normalsize' ? null : next })
          return true
        },
    }
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin<DecorationSet>({
        key: rulesKey,
        state: {
          init: (_c, state) => ruleDecorations(state.doc),
          apply: (tr, old) => (tr.docChanged ? ruleDecorations(tr.doc) : old),
        },
        props: { decorations: (state) => rulesKey.getState(state) },
        view: () => {
          // the columns are laid out before the lines are broken: a p{} column's width is its lines' width
          registerPass('tables', 5, () => {
            for (const v of views) v.layout()
            return false
          })
          return {}
        },
      }),
    ]
  },
  parseHTML() {
    return [{ tag: 'table' }]
  },
  renderHTML({ node }) {
    const a = node.attrs
    const wrap: Record<string, string> = { class: 'tableWrapper', 'data-place': a.place ?? 'center', 'data-end': a.end ?? '' }
    if (a.size) wrap['data-size'] = a.size
    if (a.float) {
      wrap['data-float'] = ''
      wrap['data-fps'] = a.fps ?? 'h'
    }
    if (a.label) wrap['data-label'] = a.label
    const out: [string, ...any[]] = ['div', wrap, ['table', ['tbody', 0]]]
    if (a.caption != null) {
      wrap['data-caption'] = a.caption
      wrap['data-cappos'] = a.cappos ?? 'below'
      const cap = ['div', { class: 'tab-caption', contenteditable: 'false' }, ['span', { class: 'cap-text', contenteditable: 'plaintext-only' }, a.caption]]
      if (a.cappos === 'above') out.splice(2, 0, cap)
      else out.push(cap)
    }
    return out
  },
})
