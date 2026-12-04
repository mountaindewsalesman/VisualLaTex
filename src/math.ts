import { Node, mergeAttributes, Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection, TextSelection, NodeSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { MathfieldElement } from 'mathlive'

MathfieldElement.fontsDirectory = new URL('fonts/', document.baseURI).href
MathfieldElement.soundsDirectory = null

import { MATH_ALIASES, normalizeMath } from './aliases'

const MACROS: Record<string, string> = Object.fromEntries(
  Object.entries(MATH_ALIASES).map(([k, v]) => [k, v]),
)

function configureMathfield(mf: MathfieldElement) {
  mf.mathVirtualKeyboardPolicy = 'manual'
  mf.smartFence = true
  mf.smartSuperscript = true
  mf.popoverPolicy = 'auto'
  mf.macros = { ...mf.macros, ...MACROS }
  mf.inlineShortcuts = {
    ...mf.inlineShortcuts,
    infinity: '\\infty',
    inf: '\\infty',
    '<=': '\\le',
    '>=': '\\ge',
    '!=': '\\ne',
    '->': '\\to',
    '=>': '\\implies',
    '<=>': '\\iff',
    '+-': '\\pm',
    '...': '\\dots',
  }
}

/** Focus the math field rendered for the node at `pos`. */
export function focusMathAt(view: EditorView, pos: number, where: 'start' | 'end' = 'end') {
  const tryFocus = (attempt: number) => {
    const dom = view.nodeDOM(pos) as HTMLElement | null
    const mf = dom?.querySelector?.('math-field') as MathfieldElement | null
    if (!mf) {
      if (attempt < 5) requestAnimationFrame(() => tryFocus(attempt + 1))
      return
    }
    // Focusing MathLive's keyboard sink directly takes effect synchronously, so
    // keys typed right after `$` already land inside the equation.
    const sink = mf.shadowRoot?.querySelector('[part=keyboard-sink]') as HTMLElement | null
    sink?.focus({ preventScroll: true })
    mf.focus()
    mf.executeCommand(where === 'start' ? 'moveToMathfieldStart' : 'moveToMathfieldEnd')
    if (document.activeElement !== mf && attempt < 5) requestAnimationFrame(() => tryFocus(attempt + 1))
  }
  tryFocus(0)
}

function isMath(node: PMNode | null | undefined) {
  return !!node && (node.type.name === 'mathInline' || node.type.name === 'mathDisplay')
}

type ExitDir = 'forward' | 'backward' | 'upward' | 'downward'

function makeMathView(display: boolean) {
  return ({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) => {
    let current = node
    const dom = document.createElement(display ? 'div' : 'span')
    dom.className = display ? 'math-display' : 'math-inline'
    dom.contentEditable = 'false'

    const mf = new MathfieldElement()
    if (!display) mf.setAttribute('default-mode', 'inline-math')
    mf.addEventListener('mount', () => configureMathfield(mf), { once: true })
    mf.value = node.attrs.latex
    dom.append(mf)

    let numBtn: HTMLButtonElement | null = null
    if (display) {
      dom.classList.toggle('numbered', !!node.attrs.numbered)
      numBtn = document.createElement('button')
      numBtn.className = 'eq-num-toggle'
      numBtn.title = 'Toggle equation number'
      numBtn.textContent = '#'
      numBtn.addEventListener('mousedown', (e) => e.preventDefault())
      numBtn.addEventListener('click', () => {
        const pos = getPos()
        if (typeof pos !== 'number') return
        editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'numbered', !current.attrs.numbered))
      })
      dom.append(numBtn)
    }

    const view = () => editor.view

    const exit = (dir: ExitDir) => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      const { doc } = v.state
      const after = pos + current.nodeSize
      let tr = v.state.tr
      let sel: Selection
      const back = dir === 'backward' || dir === 'upward'
      if (!display) {
        sel = TextSelection.create(doc, back ? pos : after)
      } else if (back) {
        const $p = doc.resolve(pos)
        const found = Selection.findFrom($p, -1, true)
        if (found) sel = found
        else {
          tr = tr.insert(pos, v.state.schema.nodes.paragraph.create())
          sel = TextSelection.create(tr.doc, pos + 1)
        }
      } else {
        const $a = doc.resolve(after)
        const found = Selection.findFrom($a, 1, true)
        if (found) sel = found
        else {
          tr = tr.insert(after, v.state.schema.nodes.paragraph.create())
          sel = TextSelection.create(tr.doc, after + 1)
        }
      }
      v.focus()
      v.dispatch(tr.setSelection(sel).scrollIntoView())
    }

    const remove = () => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      let tr = v.state.tr.delete(pos, pos + current.nodeSize)
      if (display) {
        // keep a paragraph where the equation was so the caret has a home
        const para = v.state.schema.nodes.paragraph.create()
        tr = tr.insert(pos, para)
        tr = tr.setSelection(TextSelection.create(tr.doc, pos + 1))
      } else {
        tr = tr.setSelection(TextSelection.create(tr.doc, pos))
      }
      v.focus()
      v.dispatch(tr)
    }

    const toDisplay = () => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      const $pos = v.state.doc.resolve(pos)
      const para = $pos.parent
      if (para.type.name !== 'paragraph' || para.childCount !== 1) return false
      const start = $pos.before()
      const tr = v.state.tr.replaceWith(start, start + para.nodeSize, v.state.schema.nodes.mathDisplay.create({ latex: '' }))
      v.dispatch(tr)
      focusMathAt(v, start, 'end')
      return true
    }

    mf.addEventListener('input', () => {
      let v = mf.getValue()
      const norm = normalizeMath(v)
      if (norm !== v) {
        const p = mf.position
        mf.setValue(norm, { silenceNotifications: true })
        try { mf.position = Math.min(p + 1, mf.lastOffset) } catch { /* ignore */ }
        v = mf.getValue()
      }
      const pos = getPos()
      if (typeof pos !== 'number' || v === current.attrs.latex) return
      view().dispatch(view().state.tr.setNodeAttribute(pos, 'latex', v))
    })

    mf.addEventListener('move-out', (e: Event) => {
      e.preventDefault()
      exit((e as CustomEvent).detail.direction)
    })

    mf.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        const mod = e.metaKey || e.ctrlKey
        const empty = mf.getValue().trim() === ''
        let handled = true
        if (e.key === 'Escape') exit('forward')
        else if (e.key === 'Enter' && mod) {
          exit('forward')
          editor.commands.insertPageBreak()
        } else if (e.key === 'Enter' && e.shiftKey && display) {
          // multi-line equation
          if (!/\\begin\{(aligned|gathered|split|cases)/.test(mf.getValue())) {
            const v = mf.getValue()
            mf.setValue(`\\begin{aligned}${v}\\\\ \\end{aligned}`)
            mf.executeCommand('moveToMathfieldEnd')
          } else {
            mf.executeCommand('addRowAfter')
          }
        } else if (e.key === 'Enter' && !e.shiftKey) exit('forward')
        else if (e.key === '$') {
          if (!(empty && !display && toDisplay())) exit('forward')
        } else if (e.key === 'Backspace' && empty) remove()
        else handled = false
        if (handled) {
          e.preventDefault()
          e.stopPropagation()
        }
      },
      { capture: true },
    )

    mf.addEventListener('focus', () => dom.classList.add('editing'))
    mf.addEventListener('blur', () => {
      dom.classList.remove('editing')
      // Throw away equations that were created and abandoned empty.
      setTimeout(() => {
        if (document.activeElement === mf) return
        const pos = getPos()
        if (typeof pos !== 'number') return
        const n = view().state.doc.nodeAt(pos)
        if (n === current && (current.attrs.latex ?? '').trim() === '') {
          view().dispatch(view().state.tr.delete(pos, pos + current.nodeSize))
        }
      }, 50)
    })

    return {
      dom,
      update(n: PMNode) {
        if (n.type !== current.type) return false
        current = n
        if (mf.getValue() !== n.attrs.latex) mf.setValue(n.attrs.latex, { silenceNotifications: true })
        if (display) dom.classList.toggle('numbered', !!n.attrs.numbered)
        return true
      },
      selectNode() {
        dom.classList.add('selected')
      },
      deselectNode() {
        dom.classList.remove('selected')
      },
      stopEvent(e: Event) {
        const t = e.target as globalThis.Node | null
        if (!t) return false
        return t === mf || mf.contains(t) || (numBtn != null && numBtn.contains(t))
      },
      ignoreMutation() {
        return true
      },
    }
  }
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    math: {
      insertInlineMath: (latex?: string) => ReturnType
      insertDisplayMath: (latex?: string, numbered?: boolean) => ReturnType
    }
  }
}

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'span[data-math-inline]', getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute('data-latex') ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-math-inline': '', 'data-latex': node.attrs.latex }), `$${node.attrs.latex}$`]
  },
  renderText({ node }) {
    return `$${node.attrs.latex}$`
  },
  addNodeView() {
    return makeMathView(false) as any
  },
  addCommands() {
    return {
      insertInlineMath:
        (latex = '') =>
        ({ state, dispatch, view }) => {
          const { from } = state.selection
          if (dispatch) {
            dispatch(state.tr.replaceSelectionWith(this.type.create({ latex }), false))
            focusMathAt(view, from, 'end')
          }
          return true
        },
    }
  },
})

export const MathDisplay = Node.create({
  name: 'mathDisplay',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { latex: { default: '' }, numbered: { default: false } }
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-math-display]',
        getAttrs: (el) => ({
          latex: (el as HTMLElement).getAttribute('data-latex') ?? '',
          numbered: (el as HTMLElement).hasAttribute('data-numbered'),
        }),
      },
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-math-display': '',
        'data-latex': node.attrs.latex,
        ...(node.attrs.numbered ? { 'data-numbered': '' } : {}),
      }),
      `\\[${node.attrs.latex}\\]`,
    ]
  },
  addNodeView() {
    return makeMathView(true) as any
  },
  addCommands() {
    return {
      insertDisplayMath:
        (latex = '', numbered = false) =>
        ({ state, dispatch, view }) => {
          const node = this.type.create({ latex, numbered })
          const { $from } = state.selection
          let tr = state.tr
          let pos: number
          // Replace an empty paragraph, otherwise insert after the current block.
          if ($from.parent.type.name === 'paragraph' && $from.parent.content.size === 0 && $from.depth >= 1) {
            pos = $from.before()
            tr = tr.replaceWith(pos, $from.after(), node)
          } else {
            pos = $from.depth >= 1 ? $from.after(1) : $from.pos
            tr = tr.insert(pos, node)
          }
          if (dispatch) {
            dispatch(tr)
            focusMathAt(view, pos, 'end')
          }
          return true
        },
    }
  },
})

/** `$` typed in text: open an inline equation (wrapping any selected text). */
function startMath(view: EditorView, from: number, to: number): boolean {
  const { state } = view
  const $from = state.doc.resolve(from)
  if ($from.parent.type.spec.code) return false
  if (!$from.parent.inlineContent) return false
  if ($from.marks().some((m) => m.type.name === 'code')) return false
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, '\ufffc')
  if (before === '\\' && from === to) {
    // escaped dollar: \$ -> literal $
    view.dispatch(state.tr.insertText('$', from - 1, to))
    return true
  }
  const selected = state.doc.textBetween(from, to)
  const node = state.schema.nodes.mathInline.create({ latex: normalizeMath(selected) })
  view.dispatch(state.tr.replaceWith(from, to, node))
  focusMathAt(view, from, 'end')
  return true
}

/**
 * Keyboard glue between the text and the math fields: arrow keys walk into
 * equations, `$` opens inline math, Backspace steps into the previous equation.
 */
export const MathKeys = Extension.create({
  name: 'mathKeys',
  addKeyboardShortcuts() {
    return {
      'Mod-m': () => this.editor.commands.insertInlineMath(),
      'Mod-Shift-m': () => this.editor.commands.insertDisplayMath(),
      'Mod-Shift-e': () => this.editor.commands.insertDisplayMath('', true),
    }
  },
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('mathKeys'),
        props: {
          handleTextInput(view, from, to, text) {
            return text === '$' && startMath(view, from, to)
          },
          handleKeyDown(view, event) {
            if (event.key === '$' && !event.metaKey && !event.ctrlKey && !event.altKey) {
              const { from, to } = view.state.selection
              if (startMath(view, from, to)) {
                event.preventDefault()
                return true
              }
              return false
            }
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
            const { state } = view
            const sel = state.selection
            if (sel instanceof NodeSelection && isMath(sel.node)) {
              if (event.key === 'Enter') {
                focusMathAt(view, sel.from, 'end')
                return true
              }
              return false
            }
            if (!sel.empty) return false
            const $c = sel.$from
            const key = event.key

            // Inline equations next to the caret.
            if ((key === 'ArrowRight' || key === 'Delete') && $c.nodeAfter?.type.name === 'mathInline') {
              focusMathAt(view, $c.pos, 'start')
              return true
            }
            if ((key === 'ArrowLeft' || key === 'Backspace') && $c.nodeBefore?.type.name === 'mathInline') {
              focusMathAt(view, $c.pos - $c.nodeBefore.nodeSize, 'end')
              return true
            }

            // Display equations next to the current text block.
            if ($c.depth < 1) return false
            const atEnd = $c.parentOffset === $c.parent.content.size
            const atStart = $c.parentOffset === 0
            const blockAfterPos = $c.after()
            const blockBeforePos = $c.before()
            const nodeAfterBlock = state.doc.resolve(blockAfterPos).nodeAfter
            const nodeBeforeBlock = state.doc.resolve(blockBeforePos).nodeBefore

            const goingDown = (key === 'ArrowRight' && atEnd) || (key === 'ArrowDown' && view.endOfTextblock('down'))
            const goingUp = (key === 'ArrowLeft' && atStart) || (key === 'ArrowUp' && view.endOfTextblock('up'))
            if (goingDown && nodeAfterBlock?.type.name === 'mathDisplay') {
              focusMathAt(view, blockAfterPos, 'start')
              return true
            }
            if (goingUp && nodeBeforeBlock?.type.name === 'mathDisplay') {
              focusMathAt(view, blockBeforePos - nodeBeforeBlock.nodeSize, 'end')
              return true
            }
            if (key === 'Backspace' && atStart && nodeBeforeBlock?.type.name === 'mathDisplay') {
              const eqPos = blockBeforePos - nodeBeforeBlock.nodeSize
              if ($c.parent.content.size === 0 && $c.parent.type.name === 'paragraph') {
                view.dispatch(state.tr.delete(blockBeforePos, blockAfterPos))
              }
              focusMathAt(view, eqPos, 'end')
              return true
            }
            return false
          },
        },
      }),
    ]
  },
})

