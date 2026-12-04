import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

/*
 * Vertical space: \vspace{…}, \vspace*{…}, \bigskip, \medskip, \smallskip,
 * \vfill and \addvspace{…}. Shown as real empty space of the right height,
 * with a label to retype the amount and a handle to drag it taller or shorter.
 */

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    vspace: { insertVspace: (amount?: string) => ReturnType }
  }
}

/** Fixed amounts of the named skips, as LaTeX gives them (without stretch). */
const NAMED: Record<string, string> = { bigskip: '12pt', medskip: '6pt', smallskip: '3pt' }

/** Pixels per unit (CSS px at 96 dpi); em/ex resolved against the font size. pdfTeX's px is \\pdfpxdimen, 1bp by default. */
const PX: Record<string, number> = { pt: 96 / 72.27, bp: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pc: (12 * 96) / 72.27, px: 96 / 72, dd: (1238 / 1157) * (96 / 72.27), cc: 12 * (1238 / 1157) * (96 / 72.27), sp: 96 / 72.27 / 65536 }
/** Lengths that are font-relative (in em). */
const LENGTHS_EM: Record<string, number> = { baselineskip: 1.2, normalbaselineskip: 1.2, parskip: 0, bigskipamount: 1, medskipamount: 0.5, smallskipamount: 0.25, topsep: 0.67, itemsep: 0.33, parindent: 1.5, fill: 0, stretch: 0 }
/** Lengths that are page-relative (fraction of the text height). */
const LENGTHS_PAGE: Record<string, number> = { textheight: 1, paperheight: 1.3, pageheight: 1.3 }

export interface Length {
  px: number
  /** the number and unit, when the amount is that simple (so it can be dragged) */
  value?: number
  unit?: string
  fill?: boolean
}

/** Best-effort length of a LaTeX dimension, e.g. "1.5cm", "-2\\baselineskip", "0.1\\textheight", "1em plus 1fill". */
export function parseLength(amount: string, fontPx = 16, textHeightPx = 900): Length {
  const s = amount.trim().replace(/\s+(plus|minus)\s[\s\S]*$/, '')
  if (/^\\(fill|vfill|stretch)/.test(s)) return { px: 0, fill: true }
  const m = /^([-+]?\s*(?:\d+\.?\d*|\.\d+)?)\s*(?:([a-z]{2})\b|\\([a-zA-Z]+))/.exec(s)
  if (!m) return { px: 0 }
  const numStr = m[1].replace(/\s/g, '')
  const n = numStr === '' || numStr === '+' ? 1 : numStr === '-' ? -1 : parseFloat(numStr)
  if (m[2]) {
    const u = m[2]
    if (u === 'em') return { px: n * fontPx, value: n, unit: u }
    if (u === 'ex') return { px: n * fontPx * 0.45, value: n, unit: u }
    if (u in PX) return { px: n * PX[u], value: n, unit: u }
    return { px: 0 }
  }
  const name = m[3]
  if (name in LENGTHS_EM) return { px: n * LENGTHS_EM[name] * fontPx, fill: name === 'fill' || name === 'stretch' }
  if (name in LENGTHS_PAGE) return { px: n * LENGTHS_PAGE[name] * textHeightPx }
  return { px: n * fontPx }
}

const fmt = (v: number) => String(Math.round(v * 100) / 100)

export const Vspace = Node.create({
  name: 'vspace',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      /** \vspace, \vspace*, \bigskip, \medskip, \smallskip, \vfill or \addvspace */
      cmd: { default: 'vspace' },
      amount: { default: '1em' },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-vspace]', getAttrs: (el) => ({ cmd: (el as HTMLElement).dataset.cmd ?? 'vspace', amount: (el as HTMLElement).dataset.vspace ?? '1em' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-vspace': node.attrs.amount, 'data-cmd': node.attrs.cmd, class: 'vspace' })]
  },
  renderText: ({ node }) => vspaceLatex(node.attrs as { cmd: string; amount: string }),
  addCommands() {
    return {
      insertVspace:
        (amount = '1em') =>
        ({ commands }) =>
          commands.insertContent({ type: 'vspace', attrs: { cmd: 'vspace', amount } }),
    }
  },
  addNodeView() {
    return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
      let current = node
      const dom = document.createElement('div')
      dom.className = 'vspace'
      dom.contentEditable = 'false'
      const label = document.createElement('button')
      label.type = 'button'
      label.className = 'vspace-label'
      label.title = 'Click to change the amount'
      const input = document.createElement('input')
      input.className = 'vspace-input'
      input.spellcheck = false
      input.hidden = true
      const grip = document.createElement('div')
      grip.className = 'vspace-grip'
      grip.title = 'Drag to change the space'
      dom.append(label, input, grip)

      const fontPx = () => parseFloat(getComputedStyle(dom).fontSize) || 16
      const textHeight = () => {
        const page = dom.closest('.ProseMirror') as HTMLElement | null
        const h = page ? parseFloat(getComputedStyle(page).getPropertyValue('--text-height')) : NaN
        return Number.isFinite(h) && h > 0 ? h : 900
      }
      const amountOf = (n: PMNode) => (n.attrs.cmd in NAMED ? NAMED[n.attrs.cmd] : n.attrs.cmd === 'vfill' ? '\\fill' : (n.attrs.amount as string))
      const paint = () => {
        const cmd = current.attrs.cmd as string
        const len = parseLength(amountOf(current), fontPx(), textHeight())
        const neg = len.px < 0
        dom.classList.toggle('negative', neg)
        dom.classList.toggle('fill', !!len.fill)
        // negative space pulls the next block up; show a thin marker instead
        dom.style.height = len.fill ? '2.5em' : `${Math.max(0, len.px)}px`
        dom.style.marginBottom = neg ? `${len.px}px` : ''
        const star = cmd === 'vspace*' ? '*' : ''
        label.textContent = cmd === 'vspace' || cmd === 'vspace*' || cmd === 'addvspace'
          ? `↕ ${current.attrs.amount}${star}`
          : `↕ \\${cmd}`
        grip.hidden = !!len.fill
      }
      paint()

      const set = (attrs: Record<string, unknown>) => {
        const pos = getPos()
        if (typeof pos !== 'number') return
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, ...attrs }))
      }
      const commit = () => {
        if (input.hidden) return
        const v = input.value.trim()
        input.hidden = true
        label.hidden = false
        if (!v) return
        const named = /^\\?(bigskip|medskip|smallskip|vfill)$/.exec(v)
        const star = /\*\s*$/.test(v)
        const amount = v.replace(/\*\s*$/, '').replace(/^\\vspace\*?\{([\s\S]*)\}$/, '$1').trim()
        if (named) set({ cmd: named[1], amount: current.attrs.amount })
        else set({ cmd: star ? 'vspace*' : current.attrs.cmd === 'addvspace' ? 'addvspace' : 'vspace', amount: /^\d*\.?\d+$/.test(amount) ? `${amount}em` : amount })
        editor.commands.focus()
      }
      label.addEventListener('mousedown', (e) => e.preventDefault())
      label.addEventListener('click', () => {
        const cmd = current.attrs.cmd as string
        input.value = cmd in NAMED || cmd === 'vfill' ? `\\${cmd}` : `${current.attrs.amount}${cmd === 'vspace*' ? '*' : ''}`
        label.hidden = true
        input.hidden = false
        input.focus()
        input.select()
      })
      input.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          input.hidden = true
          label.hidden = false
          editor.commands.focus()
        }
      })
      input.addEventListener('blur', commit)

      grip.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const fp = fontPx()
        const start = parseLength(amountOf(current), fp, textHeight())
        // keep the unit the author used when it is a plain number and unit
        const unit = start.unit && start.unit !== 'px' ? start.unit : 'em'
        const perUnit = unit === 'em' ? fp : unit === 'ex' ? fp * 0.45 : PX[unit]
        const step = unit === 'mm' || unit === 'pt' || unit === 'bp' ? 1 : unit === 'in' ? 0.05 : 0.1
        const y0 = e.clientY
        const startPx = start.px
        let last = ''
        const move = (ev: MouseEvent) => {
          const v = Math.round(Math.max(0, startPx + ev.clientY - y0) / perUnit / step) * step
          const amount = `${fmt(v)}${unit}`
          if (amount === last) return
          last = amount
          const cmd = current.attrs.cmd === 'vspace*' || current.attrs.cmd === 'addvspace' ? current.attrs.cmd : 'vspace'
          set({ cmd, amount })
        }
        const up = () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          document.body.classList.remove('resizing-v')
        }
        document.body.classList.add('resizing-v')
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      })

      return {
        dom,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          paint()
          return true
        },
        selectNode: () => dom.classList.add('ProseMirror-selectednode'),
        deselectNode: () => dom.classList.remove('ProseMirror-selectednode'),
        stopEvent: (e: Event) => e.target === input || e.target === grip || e.target === label,
        ignoreMutation: () => true,
      }
    }
  },
})

export function vspaceLatex(a: { cmd: string; amount: string }): string {
  if (a.cmd in NAMED || a.cmd === 'vfill') return `\\${a.cmd}`
  if (a.cmd === 'addvspace') return `\\addvspace{${a.amount}}`
  return `\\${a.cmd === 'vspace*' ? 'vspace*' : 'vspace'}{${a.amount}}`
}
