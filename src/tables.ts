import type { Node as PMNode } from '@tiptap/pm/model'
import { measure } from './layout'
import { parseLength } from './vspace'
import type { EditorView } from '@tiptap/pm/view'
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table'

/*
 * tabular as LaTeX sets it. The column spec is kept on the cells (alignment, the rules
 * on their sides, the width of a p{} column), \hline and friends on the rows, so the
 * tabular can be drawn and written back as it was.
 *
 * cell:  align (left | center | right | justify), bl / br (a vertical rule on the left / right),
 *        pw (width of a p{} column, as LaTeX writes it), ct (a \cline over this cell)
 * row:   rules (the rules above it: "h", "h h", "top", "mid", "bot")
 * table: end (rules below the last row), place (inline | left | center), float, caption (editable text), cappos (above | below the tabular),
 *        label, stretch / extra (\\arraystretch and \\extrarowheight in force where the table was written; layout only)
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
  // new cells make a ruled grid; a rule is on the left of a cell, the last cell also has one on its right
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

/**
 * The wrapper div carries the table's attributes (placement, caption). The caption is a plain-text editable element
 * outside the table's content; its text is the table's `caption` attribute. The wrapper also lays the columns out
 * as TeX does (see layoutColumns).
 */
class LTableView {
  dom = document.createElement('div')
  contentDOM: HTMLElement
  private table: HTMLTableElement
  private colgroup: HTMLTableColElement
  private cap: HTMLElement | null = null
  private capText!: HTMLElement
  private scheduled = false
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom.className = 'tableWrapper'
    this.table = this.dom.appendChild(document.createElement('table'))
    this.colgroup = this.table.appendChild(document.createElement('colgroup')) as HTMLTableColElement
    this.contentDOM = this.table.appendChild(document.createElement('tbody'))
    this.sync()
    this.schedule()
    document.fonts?.ready.then(() => this.schedule())
  }
  private sync() {
    const a = this.node.attrs
    const set = (k: string, v: string | null) => (v === null ? this.dom.removeAttribute(k) : this.dom.setAttribute(k, v))
    set('data-place', a.place ?? 'center')
    set('data-end', a.end ?? '')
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
  private schedule() {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (!this.dom.isConnected) requestAnimationFrame(() => this.layout())
      else this.layout()
    })
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.sync()
    this.schedule()
    return true
  }
  private layout() {
    if (this.dom.isConnected) measure(() => layoutColumns(this.dom, this.table, this.colgroup, this.contentDOM))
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
 * Column widths as TeX sets them: a column is as wide as its widest single-column cell (natural width plus 2 \tabcolsep,
 * a p{} cell is as wide as given); a \multicolumn wider than the columns it spans adds the difference to the last of them
 * (array.sty / latex.ltx \@mkpream, \multispan). Text wider than its cell is not wrapped or squeezed: it overflows, as an
 * overfull hbox does. Also measures the baseline of a line (--bl) so rows can be given TeX's strut.
 */
function layoutColumns(dom: HTMLElement, table: HTMLTableElement, colgroup: HTMLTableColElement, tbody: HTMLElement) {
  const probe = dom.appendChild(document.createElement('p'))
  probe.style.cssText = 'position:absolute;visibility:hidden;margin:0;text-indent:0;white-space:nowrap'
  probe.innerHTML = 'x<span style="display:inline-block;width:0;height:0"></span>'
  const bl = (probe.lastElementChild as HTMLElement).getBoundingClientRect().bottom - probe.getBoundingClientRect().top
  probe.remove()
  if (bl > 0) dom.style.setProperty('--bl', `${Math.round(bl * 100) / 100}px`)
  const cells: { td: HTMLTableCellElement; c0: number; span: number; w: number }[] = []
  let ncols = 0
  const range = document.createRange()
  const sizer = dom.appendChild(document.createElement('div'))
  sizer.style.cssText = 'position:absolute;visibility:hidden;height:0'
  for (const tr of Array.from(tbody.children) as HTMLTableRowElement[]) {
    let c = 0
    for (const td of Array.from(tr.cells)) {
      const span = td.colSpan || 1
      const cs = getComputedStyle(td)
      const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      let inner: number
      if (td.style.width) {
        sizer.style.width = td.style.width
        inner = sizer.getBoundingClientRect().width
      } else {
        inner = parseFloat(cs.minWidth) || 0
        for (const p of Array.from(td.children)) {
          range.selectNodeContents(p)
          inner = Math.max(inner, range.getBoundingClientRect().width)
        }
      }
      cells.push({ td, c0: c, span, w: inner + pad })
      c += span
    }
    ncols = Math.max(ncols, c)
  }
  sizer.remove()
  if (!ncols) return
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
  Array.from(colgroup.children).forEach((col, j) => ((col as HTMLElement).style.width = `${w[j]}px`))
  table.style.tableLayout = 'fixed'
  table.style.width = `${w.reduce((a, b) => a + b, 0)}px`
}

export const LTable = Table.extend({
  addNodeView() {
    return ({ node, view, getPos }) => new LTableView(node, view, getPos as () => number | undefined)
  },
  addAttributes() {
    const str = (name: string, attr: string, dflt: any = null) => ({
      default: dflt,
      parseHTML: (el: HTMLElement) => el.getAttribute(attr) ?? dflt,
      renderHTML: (a: any) => (a[name] && a[name] !== dflt ? { [attr]: a[name] } : {}),
    })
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
      stretch: { default: 1, parseHTML: (el: HTMLElement) => parseFloat(wrapperOf(el).style.getPropertyValue('--stretch')) || 1, renderHTML: () => ({}) },
      extra: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
    }
  },
  parseHTML() {
    return [{ tag: 'table' }]
  },
  renderHTML({ node }) {
    const a = node.attrs
    const wrap: Record<string, string> = { class: 'tableWrapper', 'data-place': a.place ?? 'center', 'data-end': a.end ?? '' }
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
