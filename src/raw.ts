import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { highlightHtml } from './highlight'
import { parseLength } from './vspace'
import { openPopover, refocus } from './popover'
import { citeSuggestions, labelSuggestions, parseRefCommand, isCiteCmd, isRefCmd } from './refs'
import { envLabel, isTheoremLike, theoremHeadHtml, theoremInfo, theorems } from './envs'

/*
 * Generic LaTeX support, so packages work without a dedicated interface each:
 *  - envBlock: any \begin{env}…\end{env} whose body is text (theorems, proofs,
 *    tcolorbox, custom environments…) stays an editable block and exports as-is
 *  - rawBlock: LaTeX that cannot be edited visually (TikZ, algorithms,
 *    \tableofcontents, \bibliography…) is kept verbatim, shown as coloured code
 *  - rawInline: commands inside text (\cite, \ref, \label, \SI, unknown macros)
 *    are kept verbatim and rendered as well as we can
 */

/* ------------------------------------------------------------ envBlock */

export const EnvBlock = Node.create({
  name: 'envBlock',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      env: { default: 'theorem' },
      args: { default: '' },
      /** amsart's abstract, written before \\maketitle but set after the title */
      beforeTitle: {
        default: false,
        parseHTML: (el: HTMLElement) => el.hasAttribute('data-before-title'),
        renderHTML: (a: Record<string, unknown>) => (a.beforeTitle ? { 'data-before-title': '' } : {}),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-env]', getAttrs: (el) => ({ env: (el as HTMLElement).dataset.env, args: (el as HTMLElement).dataset.args ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-env': node.attrs.env, 'data-args': node.attrs.args, class: 'env-block' }), 0]
  },
  addNodeView() {
    return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
      let current = node
      const dom = document.createElement('div')
      dom.className = 'env-block'
      const head = document.createElement('div')
      head.className = 'env-head'
      head.contentEditable = 'false'
      const content = document.createElement('div')
      content.className = 'env-body'
      dom.append(head, content)
      const paint = () => {
        const env = current.attrs.env as string
        const base = env.replace(/\*$/, '')
        const info = theoremInfo(env)
        const thm = !!info || base === 'proof'
        dom.dataset.env = base
        dom.classList.toggle('theorem', thm)
        dom.classList.toggle('upright', base === 'proof' || (info ? info.style !== 'plain' : !thm))
        dom.classList.toggle('proof', base === 'proof')
        const opt = /^\s*\[([^\]]*)\]/.exec(current.attrs.args ?? '')
        head.innerHTML = ''
        const name = document.createElement('span')
        name.className = 'env-name'
        if (thm) name.innerHTML = theoremHeadHtml(env, opt?.[1])
        else name.textContent = envLabel(env) + (opt ? ` (${opt[1]})` : '')
        const tag = document.createElement('code')
        tag.className = 'env-tag'
        tag.textContent = `\\begin{${env}}${current.attrs.args ?? ''}`
        tag.title = 'Click to change the environment'
        tag.addEventListener('mousedown', (e) => e.preventDefault())
        tag.addEventListener('click', () => {
          openPopover({
            anchor: tag,
            title: 'Environment and arguments',
            placeholder: 'theorem[Pythagoras]',
            value: `${env}${current.attrs.args ?? ''}`,
            wide: true,
            onSubmit: (v) => {
              refocus(editor.view)
              const m = /^\s*([A-Za-z@*]+)\s*([\s\S]*)$/.exec(v)
              const pos = getPos()
              if (!m || typeof pos !== 'number') return
              editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { env: m[1], args: m[2].trim() }))
            },
            onCancel: () => refocus(editor.view),
          })
        })
        head.append(name, tag)
      }
      paint()
      return {
        dom,
        contentDOM: content,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          paint()
          return true
        },
        ignoreMutation: (m: MutationRecord | { type: 'selection'; target: globalThis.Node }) => head.contains(m.target),
        stopEvent: (e: Event) => head.contains(e.target as globalThis.Node),
      }
    }
  },
})

/* ------------------------------------------------------------ rawBlock */

export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'div[data-raw-latex]', getAttrs: (el) => ({ latex: (el as HTMLElement).dataset.rawLatex ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-raw-latex': node.attrs.latex }), ['pre', node.attrs.latex]]
  },
  renderText: ({ node }) => node.attrs.latex,
  addNodeView() {
    return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
      let current = node
      const dom = document.createElement('div')
      dom.className = 'raw-block'
      dom.contentEditable = 'false'
      const head = document.createElement('div')
      head.className = 'raw-head'
      const pre = document.createElement('pre')
      pre.className = 'raw-code'
      const ta = document.createElement('textarea')
      ta.className = 'raw-edit'
      ta.spellcheck = false
      ta.hidden = true
      dom.append(head, pre, ta)
      const label = () => {
        const l = current.attrs.latex as string
        const env = /^\\begin\{([^}]+)\}/.exec(l)
        const cmd = /^\\([a-zA-Z]+)/.exec(l)
        return env ? env[1] : cmd ? `\\${cmd[1]}` : 'LaTeX'
      }
      const paint = () => {
        head.textContent = `${label()} · LaTeX, kept as written`
        pre.innerHTML = highlightHtml(current.attrs.latex, 'latex') || '<span class="muted">empty</span>'
      }
      paint()
      const fit = () => {
        ta.style.height = 'auto'
        ta.style.height = `${ta.scrollHeight + 2}px`
      }
      const open = () => {
        ta.value = current.attrs.latex
        ta.hidden = false
        pre.hidden = true
        dom.classList.add('editing')
        fit()
        ta.focus()
      }
      const close = (move?: 1 | -1) => {
        if (ta.hidden) return
        ta.hidden = true
        pre.hidden = false
        dom.classList.remove('editing')
        const pos = getPos()
        if (typeof pos !== 'number') return
        let tr = editor.state.tr
        if (ta.value !== current.attrs.latex) tr = tr.setNodeAttribute(pos, 'latex', ta.value)
        if (move) {
          const target = move > 0 ? pos + current.nodeSize : pos
          const $t = tr.doc.resolve(Math.min(target, tr.doc.content.size))
          const sel = TextSelection.findFrom($t, move, true)
          if (sel) tr = tr.setSelection(sel)
          editor.view.focus()
        }
        editor.view.dispatch(tr)
      }
      dom.addEventListener('dblclick', open)
      if (!current.attrs.latex) setTimeout(open, 0)
      pre.addEventListener('click', () => {
        if (dom.classList.contains('selected')) open()
      })
      ta.addEventListener('input', fit)
      ta.addEventListener('blur', () => close())
      ta.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Escape') close(1)
        if (e.key === 'ArrowDown' && ta.selectionStart === ta.value.length) close(1)
        if (e.key === 'ArrowUp' && ta.selectionStart === 0) close(-1)
        if (e.key === 'Tab') {
          e.preventDefault()
          ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end')
        }
      })
      return {
        dom,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          if (ta.hidden) paint()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        stopEvent: (e: Event) => e.target === ta,
        ignoreMutation: () => true,
        open,
      }
    }
  },
})

/* ----------------------------------------------------------- rawInline */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const UNITS: Record<string, string> = {
  meter: 'm', metre: 'm', second: 's', kilogram: 'kg', gram: 'g', ampere: 'A', kelvin: 'K', mole: 'mol', candela: 'cd',
  newton: 'N', joule: 'J', watt: 'W', pascal: 'Pa', hertz: 'Hz', volt: 'V', ohm: 'Ω', coulomb: 'C', farad: 'F', tesla: 'T',
  henry: 'H', weber: 'Wb', liter: 'L', litre: 'L', electronvolt: 'eV', degreeCelsius: '°C', celsius: '°C', percent: '%', degree: '°',
  kilo: 'k', mega: 'M', giga: 'G', milli: 'm', micro: 'µ', nano: 'n', pico: 'p', centi: 'c', minute: 'min', hour: 'h', day: 'd',
}
function unitText(u: string) {
  return u
    .replace(/\\per\s*\\?([a-zA-Z]+)/g, (_m, x) => `/${UNITS[x] ?? x}`)
    .replace(/\\(squared|cubed)/g, (_m, p) => (p === 'squared' ? '²' : '³'))
    .replace(/\\([a-zA-Z]+)/g, (_m, x) => UNITS[x] ?? x)
    .replace(/\^\{?(-?\d+)\}?/g, (_m, p: string) => p.replace(/-/g, '⁻').replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+d]))
    .replace(/[~.]/g, '·')
    .replace(/\s+/g, ' ')
    .trim()
}

/** best-effort rendering of an inline command: [html, kind] */
export function renderInlineCommand(latex: string): { html: string; kind: string } {
  const m = /^\\([a-zA-Z]+\*?)((?:\s*\[[^\]]*\])*)((?:\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*)\s*$/.exec(latex)
  if (!m) return { html: esc(latex), kind: 'latex' }
  const name = m[1].replace(/\*$/, '')
  const args = [...m[3].matchAll(/\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((a) => a[1])
  const opt = /\[([^\]]*)\]/.exec(m[2])?.[1]
  const a0 = args[0] ?? ''
  // \problem, \sol[note]: a theorem environment started by its command (amsthm allows it)
  if (m[1] in theorems && !args.length) return { html: theoremHeadHtml(m[1], opt), kind: 'thm' }
  // \vspace inside a paragraph: space below the current line (a strut that deepens the line)
  if (name === 'vspace' || name === 'addvspace') {
    const px = Math.max(0, parseLength(a0, 16).px)
    return { html: `<span class="vsp-strut" style="height: calc(1.2em + ${px.toFixed(1)}px)"></span>`, kind: 'vsp' }
  }
  // \and between authors: a gap (the stylesheet spaces it, see front.ts)
  if (name === 'and' && !args.length) return { html: '', kind: 'and' }
  if (name === 'today') return { html: esc(new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })), kind: 'text' }
  if (name === 'label') return { html: `⌖ ${esc(a0)}`, kind: 'label' }
  if (/^(ref|eqref|autoref|cref|Cref|nameref|pageref|vref|cpageref)$/.test(name)) return { html: (name === 'eqref' ? `(${esc(a0)})` : `→ ${esc(a0)}`), kind: 'ref' }
  if (/^(cite|citep|citet|parencite|textcite|autocite|footcite|citeauthor|citeyear|nocite|Cite)$/.test(name))
    return { html: `[${esc(a0.split(',').map((s) => s.trim()).join(', '))}${opt ? `, ${esc(opt)}` : ''}]`, kind: 'cite' }
  if (name === 'SI' || name === 'qty') return { html: `${esc(a0)} ${esc(unitText(args[1] ?? ''))}`, kind: 'text' }
  if (name === 'si' || name === 'unit') return { html: esc(unitText(a0)), kind: 'text' }
  if (name === 'num') return { html: esc(a0.replace(/e(-?\d+)/i, (_x, p) => ` × 10^${p}`)), kind: 'text' }
  if (name === 'textsc') return { html: `<span style="font-variant: small-caps">${esc(a0)}</span>`, kind: 'text' }
  if (name === 'hl' || name === 'highlight') return { html: `<mark>${esc(a0)}</mark>`, kind: 'text' }
  if (name === 'todo') return { html: `TODO: ${esc(a0)}`, kind: 'todo' }
  if (name === 'footnote' || name === 'footnotetext') return { html: `<sup>*</sup>`, kind: 'note' }
  if (name === 'href') return { html: esc(args[1] ?? a0), kind: 'text' }
  if (args.length === 1 && a0 && !/\\/.test(a0)) return { html: esc(a0), kind: 'cmd' }
  return { html: esc(latex), kind: 'latex' }
}

export const RawInline = Node.create({
  name: 'rawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'span[data-raw-latex]', getAttrs: (el) => ({ latex: (el as HTMLElement).dataset.rawLatex ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-raw-latex': node.attrs.latex }), node.attrs.latex]
  },
  renderText: ({ node }) => node.attrs.latex,
  addNodeView() {
    return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
      let current = node
      const dom = document.createElement('span')
      dom.contentEditable = 'false'
      const paint = () => {
        const { html, kind } = renderInlineCommand(current.attrs.latex)
        dom.className = `raw-inline raw-${kind}`
        dom.innerHTML = html
        const c = parseRefCommand(current.attrs.latex)
        dom.title = `${current.attrs.latex}\n${c && (isCiteCmd(c.cmd) || isRefCmd(c.cmd) || c.cmd === 'label') ? 'Click' : 'Double-click'} to edit`
      }
      paint()
      const edit = () => {
        const latex: string = current.attrs.latex
        const cmd = parseRefCommand(latex)
        const cite = !!cmd && isCiteCmd(cmd.cmd)
        const ref = !!cmd && isRefCmd(cmd.cmd)
        const label = !!cmd && cmd.cmd === 'label'
        const keyed = cite || ref || label
        const apply = (next: string) => {
          const pos = getPos()
          if (typeof pos !== 'number') return
          if (!next.trim()) editor.view.dispatch(editor.state.tr.delete(pos, pos + current.nodeSize))
          else editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'latex', next.trim()))
        }
        openPopover({
          anchor: dom,
          title: cite ? `\\${cmd!.cmd}: keys (comma-separated)` : ref ? `\\${cmd!.cmd}: label` : label ? '\\label: name' : 'LaTeX',
          placeholder: cite ? 'key1, key2' : keyed ? 'name' : '\\command{…}',
          value: keyed ? cmd!.keys : latex,
          suggestions: cite ? citeSuggestions : ref ? labelSuggestions : undefined,
          list: cite,
          wide: !keyed,
          onSubmit: (v) => {
            refocus(editor.view)
            apply(keyed ? (v ? `\\${cmd!.cmd}${cmd!.opts}{${v}}` : '') : v)
          },
          onCancel: () => refocus(editor.view),
        })
      }
      // references open on a single click; other raw commands on a double click
      dom.addEventListener('click', () => {
        const c = parseRefCommand(current.attrs.latex)
        if (c && (isCiteCmd(c.cmd) || isRefCmd(c.cmd) || c.cmd === 'label')) edit()
      })
      dom.addEventListener('dblclick', () => {
        const c = parseRefCommand(current.attrs.latex)
        if (!c || !(isCiteCmd(c.cmd) || isRefCmd(c.cmd) || c.cmd === 'label')) edit()
      })
      return {
        dom,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          paint()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        ignoreMutation: () => true,
      }
    }
  },
})
