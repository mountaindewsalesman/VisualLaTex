import type { Node as PMNode } from '@tiptap/pm/model'
import { parseLength } from './vspace'
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table'

/*
 * tabular as LaTeX sets it. The column spec is kept on the cells (alignment, the rules
 * on their sides, the width of a p{} column), \hline and friends on the rows, so the
 * tabular can be drawn and written back as it was.
 *
 * cell:  align (left | center | right | justify), bl / br (a vertical rule on the left / right),
 *        pw (width of a p{} column, as LaTeX writes it), ct (a \cline over this cell)
 * row:   rules (the rules above it: "h", "h h", "top", "mid", "bot")
 * table: end (rules below the last row), place (inline | left | center), float, caption, label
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

/** The wrapper div carries the table's attributes (placement, caption); the caption is not part of the editable content. */
class LTableView {
  dom = document.createElement('div')
  contentDOM: HTMLElement
  private cap: HTMLElement | null = null
  constructor(private node: PMNode) {
    this.dom.className = 'tableWrapper'
    const table = this.dom.appendChild(document.createElement('table'))
    this.contentDOM = table.appendChild(document.createElement('tbody'))
    this.sync()
  }
  private sync() {
    const a = this.node.attrs
    const set = (k: string, v: string | null) => (v === null ? this.dom.removeAttribute(k) : this.dom.setAttribute(k, v))
    set('data-place', a.place ?? 'center')
    set('data-end', a.end ?? '')
    set('data-float', a.float ? '' : null)
    set('data-fps', a.float ? (a.fps ?? 'h') : null)
    set('data-label', a.label || null)
    set('data-caption', a.caption || null)
    if (a.caption) {
      if (!this.cap) {
        this.cap = this.dom.appendChild(document.createElement('div'))
        this.cap.className = 'tab-caption'
        this.cap.contentEditable = 'false'
      }
      this.cap.textContent = a.caption
    } else if (this.cap) {
      this.cap.remove()
      this.cap = null
    }
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.sync()
    return true
  }
  ignoreMutation(m: { target: Node; type: string }) {
    return !this.contentDOM.contains(m.target) && m.type !== 'selection'
  }
}

export const LTable = Table.extend({
  addNodeView() {
    return ({ node }) => new LTableView(node)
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
    if (a.caption) {
      wrap['data-caption'] = a.caption
      out.push(['div', { class: 'tab-caption', contenteditable: 'false' }, a.caption])
    }
    return out
  },
})
